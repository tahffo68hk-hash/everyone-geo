import { CORPUS, type CorpusDoc } from './corpus';
import { createEmbedder, type EmbeddingBackendName, type EmbeddingInfo, type Embedder } from './embeddings';
import { contentTokens, cosine, embed as hashEmbed, tokens } from './text';

export type SearchHit = {
  doc: CorpusDoc;
  score: number;
  cosine: number;
  bm25: number;
};

/**
 * How dense and BM25 scores combine. `linear` is `alpha * cosine + (1 - alpha) * bm25 / max(bm25)`.
 * `rrf` is reciprocal rank fusion, rescaled so the best possible document scores 1.
 */
export type Fusion = { kind: 'linear'; alpha: number } | { kind: 'rrf'; k: number };

export const DEFAULT_FUSION: Fusion = { kind: 'linear', alpha: 0.5 };

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const HASH_MODEL = 'fnv1a-hashing-trick-128';

type DocStats = {
  doc: CorpusDoc;
  vector: Float64Array;
  tf: Map<string, number>;
  length: number;
};

/**
 * In-memory hybrid index: embedding cosine + BM25.
 * `KnowledgeIndex.create()` loads local all-MiniLM-L6-v2 unless another backend is named.
 * `KnowledgeIndex.hash()` is the hashing-trick baseline and does not download a model.
 * Backend `openai` is the only path that calls a paid embedding API, and only when enabled.
 */
export class KnowledgeIndex {
  private constructor(
    private readonly stats: DocStats[],
    private readonly embedder: Embedder,
    private readonly df: Map<string, number>,
    private readonly avgLength: number,
    private readonly fusion: Fusion = DEFAULT_FUSION,
  ) {}

  static async create(options: {
    docs?: CorpusDoc[];
    backend?: EmbeddingBackendName;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    embedder?: Embedder;
    fusion?: Fusion;
  } = {}): Promise<KnowledgeIndex> {
    const docs = options.docs ?? CORPUS;
    const embedder = options.embedder ?? await createEmbedder(options);
    const vectors = await embedder.embedMany(docs.map(docText));
    return KnowledgeIndex.fromVectors(docs, embedder, vectors, options.fusion);
  }

  /** Synchronous hashing-trick index for the lexical baseline and the in-process load microbenchmark. */
  static hash(docs: CorpusDoc[] = CORPUS): KnowledgeIndex {
    const embedder = hashEmbedder();
    return KnowledgeIndex.fromVectors(docs, embedder, docs.map(doc => hashEmbed(docText(doc))));
  }

  private static fromVectors(docs: CorpusDoc[], embedder: Embedder, vectors: Float64Array[], fusion?: Fusion): KnowledgeIndex {
    const stats = docs.map((doc, index) => {
      const list = tokens(docText(doc));
      const tf = new Map<string, number>();
      for (const token of list) tf.set(token, (tf.get(token) ?? 0) + 1);
      return { doc, vector: vectors[index], tf, length: list.length };
    });
    const df = new Map<string, number>();
    for (const row of stats) {
      for (const token of row.tf.keys()) df.set(token, (df.get(token) ?? 0) + 1);
    }
    const total = stats.reduce((sum, row) => sum + row.length, 0);
    return new KnowledgeIndex(stats, embedder, df, stats.length ? total / stats.length : 0, fusion);
  }

  get size(): number {
    return this.stats.length;
  }

  get embedding(): EmbeddingInfo {
    return { backend: this.embedder.backend, model: this.embedder.model, dims: this.embedder.dims };
  }

  private readonly sentenceCache = new Map<string, Float64Array>();

  /** Embeds a question with the index's own backend, so reader scores share the retrieval space. */
  async embedQuery(text: string): Promise<Float64Array> {
    return this.embedder.embed(text);
  }

  /** Corpus sentences are a fixed set, so their vectors are cached. Do not pass user text here. */
  async embedSentences(texts: string[]): Promise<Float64Array[]> {
    const missing = [...new Set(texts.filter(text => !this.sentenceCache.has(text)))];
    const vectors = await this.embedder.embedMany(missing);
    missing.forEach((text, index) => this.sentenceCache.set(text, vectors[index]));
    return texts.map(text => this.sentenceCache.get(text)!);
  }

  getById(id: string): CorpusDoc | undefined {
    return this.stats.find(row => row.doc.id === id)?.doc;
  }

  async search(query: string, k = 4): Promise<SearchHit[]> {
    const queryVector = await this.embedder.embed(query);
    const queryTerms = [...new Set(contentTokens(query))];
    const raw = this.stats.map(row => ({
      doc: row.doc,
      bm25: this.bm25(row, queryTerms),
      cosine: cosine(queryVector, row.vector),
    }));
    const fused = fuse(raw, this.fusion);
    const ranked = raw.map((row, index) => ({ doc: row.doc, cosine: row.cosine, bm25: row.bm25, score: fused[index] }));
    ranked.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
    return ranked.slice(0, k);
  }

  private bm25(row: DocStats, queryTerms: string[]): number {
    const n = this.stats.length;
    let score = 0;
    for (const term of queryTerms) {
      const tf = row.tf.get(term) ?? 0;
      if (!tf) continue;
      const df = this.df.get(term) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (row.length / (this.avgLength || 1)));
      score += idf * (tf * (BM25_K1 + 1)) / denom;
    }
    return score;
  }
}

function fuse(rows: { cosine: number; bm25: number }[], fusion: Fusion): number[] {
  if (fusion.kind === 'linear') {
    const maxBm25 = rows.reduce((max, row) => Math.max(max, row.bm25), 0);
    return rows.map(row => fusion.alpha * row.cosine + (1 - fusion.alpha) * (maxBm25 > 0 ? row.bm25 / maxBm25 : 0));
  }
  const rankOf = (values: number[]) => {
    const order = values.map((value, index) => ({ value, index })).sort((a, b) => b.value - a.value);
    const ranks = new Array<number>(values.length);
    order.forEach((row, rank) => { ranks[row.index] = rank; });
    return ranks;
  };
  const dense = rankOf(rows.map(row => row.cosine));
  const lexical = rankOf(rows.map(row => row.bm25));
  const best = 2 / (fusion.k + 1);
  return rows.map((row, index) => {
    const lexicalPart = row.bm25 > 0 ? 1 / (fusion.k + 1 + lexical[index]) : 0;
    return (1 / (fusion.k + 1 + dense[index]) + lexicalPart) / best;
  });
}

function docText(doc: CorpusDoc): string {
  return doc.title + '\n' + doc.text;
}

function hashEmbedder(): Embedder {
  return {
    backend: 'hash',
    model: HASH_MODEL,
    dims: 128,
    async embed(text: string) {
      return hashEmbed(text);
    },
    async embedMany(texts: string[]) {
      return texts.map(text => hashEmbed(text));
    },
  };
}
