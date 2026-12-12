import type { CorpusDoc } from './corpus';
import { KnowledgeIndex, type SearchHit } from './index-store';
import { cosine, overlap, sentences } from './text';

export type FocusBrand = 'Lumenote' | 'Northstar Notes' | null;

export type MemoryState = { focusBrand: FocusBrand };

export type ToolCallRecord = {
  name: 'remember' | 'search_knowledge' | 'get_document' | 'compute_percentage_gap';
  args: Record<string, string | number>;
  observation: string;
};

/** Which step produced the answer text. `semantic` is the dense-backend fallback in the reader. */
export type ReaderPath = 'lexical' | 'semantic' | 'tool' | 'abstain';

export type AgentResult = {
  behavior: 'answer' | 'abstain';
  reader: ReaderPath;
  answer: string;
  citations: string[];
  retrievedDocIds: string[];
  toolCalls: ToolCallRecord[];
  memory: MemoryState;
};

const ABSTAIN = 'I don\'t have evidence in the knowledge base for that.';
const MIN_OVERLAP = 2;
const MIN_ANCHOR = 1;
/** MiniLM cosine below this is treated as unrelated text. Set from the main set's fact slice, not from `hard` items. */
const SEMANTIC_MIN_COSINE = 0.4;
const BRAND_NAMES = /northstar notes|lumenote|harbor tasks/gi;

/**
 * `overlap` counts shared content tokens. `anchor` is the same count after brand names are removed
 * from the question, so "Lumenote" alone never counts as evidence that a sentence answers it.
 * `retrieval` is the hybrid score of the sentence's document and breaks overlap ties.
 */
type ScoredSentence = { docId: string; sentence: string; overlap: number; anchor: number; rank: number; retrieval: number };

/**
 * Brand-visibility agent. The default path plans tool calls locally:
 * remember → search_knowledge → get_document or compute_percentage_gap → extractive answer.
 * It refuses when no retrieved sentence overlaps the question enough.
 */
export class BrandAgent {
  constructor(private readonly index: KnowledgeIndex) {}

  /** Local MiniLM index unless `backend` says otherwise. This is the eval default. */
  static async create(options?: Parameters<typeof KnowledgeIndex.create>[0]): Promise<BrandAgent> {
    return new BrandAgent(await KnowledgeIndex.create(options));
  }

  /** Hashing-trick index. No model download. The in-process load test uses this. */
  static hash(index = KnowledgeIndex.hash()): BrandAgent {
    return new BrandAgent(index);
  }

  get embedding() {
    return this.index.embedding;
  }

  get knowledge(): KnowledgeIndex {
    return this.index;
  }

  async answer(question: string, memory: MemoryState = { focusBrand: null }): Promise<AgentResult> {
    const toolCalls: ToolCallRecord[] = [];
    const rewritten = rewriteWithMemory(question, memory);
    const brand = detectBrand(rewritten) ?? memory.focusBrand;
    const nextMemory: MemoryState = { focusBrand: brand };
    if (brand && brand !== memory.focusBrand) {
      toolCalls.push({
        name: 'remember',
        args: { focusBrand: brand },
        observation: `focus brand set to ${brand}`,
      });
    } else if (brand) {
      toolCalls.push({
        name: 'remember',
        args: { focusBrand: brand },
        observation: `focus brand remains ${brand}`,
      });
    }

    const wide = needsWideRetrieval(rewritten);
    let hits = await this.index.search(rewritten, wide ? 8 : 4);
    toolCalls.push(searchCall(rewritten, hits));
    if (!wide && (hits[0]?.score ?? 0) < 0.2) {
      const expanded = `${rewritten} ${brand ?? 'Lumenote visibility share of voice'}`.trim();
      const extra = await this.index.search(expanded, 4);
      // The hashing-trick baseline replaces the weak hit list. A real embedding
      // keeps the original semantic hits and adds the lexical expansion.
      hits = this.embedding.backend === 'hash' ? extra : mergeHits(hits, extra);
      toolCalls.push(searchCall(expanded, extra));
    }
    const metric = metricOf(rewritten);
    if (isPercentageGap(rewritten) && metric) {
      const probe = await this.index.search(`Lumenote ${metric} percent`, 4);
      hits = mergeHits(hits, probe);
      toolCalls.push(searchCall(`Lumenote ${metric} percent`, probe));
    }
    const selected = wide ? hits.slice(0, 8) : narrowHits(hits);
    const retrievedDocIds = selected.map(hit => hit.doc.id);
    const pool = scorePool(selected, rewritten);

    if (isPercentageGap(rewritten)) {
      const computed = metric ? computeGap(pool, metric) : null;
      toolCalls.push({
        name: 'compute_percentage_gap',
        args: { metric: metric ?? 'unknown' },
        observation: computed ? computed.answer : 'could not find two brand percents',
      });
      if (computed) {
        return {
          behavior: 'answer',
          reader: 'tool',
          answer: computed.answer,
          citations: computed.citations,
          retrievedDocIds,
          toolCalls,
          memory: nextMemory,
        };
      }
    }

    if (isDefinitionQuestion(rewritten)) {
      const definition = selected.find(hit => hit.doc.tags.includes('definition'));
      if (definition) {
        const full = this.index.getById(definition.doc.id);
        toolCalls.push({
          name: 'get_document',
          args: { id: definition.doc.id },
          observation: full ? trimObservation(full.text) : 'missing document',
        });
        const fromDoc = full ? bestFromDoc(full, rewritten) : null;
        if (fromDoc && fromDoc.overlap >= MIN_OVERLAP) {
          return finishAnswer(fromDoc.sentence, [full!.id], retrievedDocIds, toolCalls, nextMemory, 'lexical');
        }
      }
    }

    const ranked = [...pool].sort((a, b) => b.rank - a.rank || b.overlap - a.overlap || b.retrieval - a.retrieval || a.docId.localeCompare(b.docId));
    const best = ranked.find(row => row.overlap >= MIN_OVERLAP && row.anchor >= MIN_ANCHOR);
    if (!best) {
      const semantic = wide || this.embedding.backend === 'hash' ? null : await this.semanticPick(rewritten, pool);
      if (semantic) {
        return finishAnswer(semantic.sentence, [semantic.docId], retrievedDocIds, toolCalls, nextMemory, 'semantic');
      }
      return {
        behavior: 'abstain',
        reader: 'abstain',
        answer: ABSTAIN,
        citations: [],
        retrievedDocIds,
        toolCalls,
        memory: nextMemory,
      };
    }
    if (wide && !isPercentageGap(rewritten)) {
      const picked = pickCompareSentences(ranked);
      if (picked.length) {
        return finishAnswer(
          picked.map(row => row.sentence).join(' '),
          unique(picked.map(row => row.docId)),
          retrievedDocIds,
          toolCalls,
          nextMemory,
          'lexical',
        );
      }
    }
    return finishAnswer(best.sentence, [best.docId], retrievedDocIds, toolCalls, nextMemory, 'lexical');
  }

  /**
   * Dense fallback for the reader: the kept sentence closest to the question in embedding space,
   * accepted only when it also shares a non-brand content word with the question.
   * The hashing-trick backend skips this; its vectors are lexical, not semantic.
   */
  private async semanticPick(question: string, pool: ScoredSentence[]): Promise<ScoredSentence | null> {
    if (!pool.length) return null;
    const queryVector = await this.index.embedQuery(question);
    const vectors = await this.index.embedSentences(pool.map(row => row.sentence));
    let top = 0;
    let topScore = -Infinity;
    vectors.forEach((vector, index) => {
      const score = cosine(queryVector, vector);
      if (score > topScore) {
        topScore = score;
        top = index;
      }
    });
    const row = pool[top];
    if (topScore < SEMANTIC_MIN_COSINE || row.anchor < MIN_ANCHOR) return null;
    return row;
  }
}

export function openSession(agent: BrandAgent) {
  let memory: MemoryState = { focusBrand: null };
  return {
    async ask(question: string): Promise<AgentResult> {
      const result = await agent.answer(question, memory);
      memory = result.memory;
      return result;
    },
    get memory(): MemoryState {
      return memory;
    },
  };
}

function finishAnswer(
  answer: string,
  citations: string[],
  retrievedDocIds: string[],
  toolCalls: ToolCallRecord[],
  memory: MemoryState,
  reader: ReaderPath,
): AgentResult {
  return { behavior: 'answer', reader, answer, citations, retrievedDocIds, toolCalls, memory };
}

function searchCall(query: string, hits: SearchHit[]): ToolCallRecord {
  const top = hits.slice(0, 3).map(hit => `${hit.doc.id}:${hit.score.toFixed(3)}`).join(', ');
  return {
    name: 'search_knowledge',
    args: { query, k: hits.length },
    observation: top || 'no hits',
  };
}

function narrowHits(hits: SearchHit[]): SearchHit[] {
  const top = hits[0]?.score ?? 0;
  const selected = hits.filter(hit => top > 0 && hit.score >= top * 0.72);
  return (selected.length ? selected : hits.slice(0, 1)).slice(0, 4);
}

function needsWideRetrieval(question: string): boolean {
  return isPercentageGap(question) || /\b(compare|versus|vs\.?)\b/i.test(question);
}

function isPercentageGap(question: string): boolean {
  return /percentage points/i.test(question);
}

function isDefinitionQuestion(question: string): boolean {
  return /how is .+ defined|definition of/i.test(question);
}

export function detectBrand(text: string): FocusBrand {
  if (/northstar notes/i.test(text)) return 'Northstar Notes';
  if (/lumenote/i.test(text)) return 'Lumenote';
  return null;
}

export function rewriteWithMemory(question: string, memory: MemoryState): string {
  if (!memory.focusBrand || detectBrand(question)) return question;
  if (!/\b(it|its|their|they)\b/i.test(question)) return question;
  return question.replace(/\b(it|its|their|they)\b/i, memory.focusBrand);
}

function metricOf(question: string): string | null {
  const q = question.toLowerCase();
  if (q.includes('share of voice')) return 'share of voice';
  if (q.includes('visibility')) return 'visibility';
  if (q.includes('recommendation')) return 'recommendation rate';
  return null;
}

function computeGap(pool: ScoredSentence[], metric: string): { answer: string; citations: string[] } | null {
  const found = new Map<string, { value: number; docId: string }>();
  const metricL = metric.toLowerCase();
  for (const row of pool) {
    if (!row.sentence.toLowerCase().includes(metricL)) continue;
    const re = /(Northstar Notes|Lumenote)[^.]{0,120}?(\d+)\s+percent/gi;
    let match: RegExpExecArray | null;
    while ((match = re.exec(row.sentence))) {
      const brand = match[1].toLowerCase() === 'lumenote' ? 'Lumenote' : 'Northstar Notes';
      if (!found.has(brand)) found.set(brand, { value: Number(match[2]), docId: row.docId });
    }
  }
  const lumenote = found.get('Lumenote');
  const northstar = found.get('Northstar Notes');
  if (!lumenote || !northstar) return null;
  const higher = northstar.value >= lumenote.value
    ? { brand: 'Northstar Notes', value: northstar.value, docId: northstar.docId }
    : { brand: 'Lumenote', value: lumenote.value, docId: lumenote.docId };
  const lower = higher.brand === 'Lumenote'
    ? { brand: 'Northstar Notes', docId: northstar.docId }
    : { brand: 'Lumenote', docId: lumenote.docId };
  const points = Math.abs(northstar.value - lumenote.value);
  return {
    answer: `${higher.brand} is ${points} percentage points above ${lower.brand} on ${metric}.`,
    citations: unique([lumenote.docId, northstar.docId]),
  };
}

function scorePool(hits: SearchHit[], question: string): ScoredSentence[] {
  const unbranded = question.replace(BRAND_NAMES, ' ');
  return hits.flatMap(hit => sentences(hit.doc.text).map(sentence => {
    const raw = overlap(question, sentence);
    return {
      docId: hit.doc.id,
      sentence,
      overlap: raw,
      anchor: overlap(unbranded, sentence),
      rank: rankScore(question, sentence, raw),
      retrieval: hit.score,
    };
  }));
}

function rankScore(question: string, sentence: string, raw: number): number {
  if (raw === 0) return 0;
  const metric = metricOf(question);
  if (metric && sentence.toLowerCase().includes(metric) && /\d+\s+percent|\d+%/.test(sentence)) return raw + 3;
  return raw;
}

function mergeHits(primary: SearchHit[], extra: SearchHit[]): SearchHit[] {
  const seen = new Set(primary.map(hit => hit.doc.id));
  return [...primary, ...extra.filter(hit => !seen.has(hit.doc.id))].slice(0, 8);
}

function bestFromDoc(doc: CorpusDoc, question: string): ScoredSentence | null {
  let best: ScoredSentence | null = null;
  for (const sentence of sentences(doc.text)) {
    const raw = overlap(question, sentence);
    const row = {
      docId: doc.id, sentence, overlap: raw, anchor: overlap(question.replace(BRAND_NAMES, ' '), sentence),
      rank: rankScore(question, sentence, raw), retrieval: 0,
    };
    if (!best || row.rank > best.rank) best = row;
  }
  return best;
}

function pickCompareSentences(ranked: ScoredSentence[]): ScoredSentence[] {
  const picked: ScoredSentence[] = [];
  const seen = new Set<string>();
  for (const row of ranked) {
    if (row.overlap < MIN_OVERLAP || seen.has(row.docId)) continue;
    picked.push(row);
    seen.add(row.docId);
    if (picked.length === 2) break;
  }
  return picked;
}

function trimObservation(text: string): string {
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}
