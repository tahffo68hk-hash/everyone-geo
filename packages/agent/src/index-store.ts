import { CORPUS, type CorpusDoc } from './corpus';
import { contentTokens, cosine, embed, tokens } from './text';

export type SearchHit = {
  doc: CorpusDoc;
  score: number;
  cosine: number;
  bm25: number;
};

const BM25_K1 = 1.2;
const BM25_B = 0.75;

type DocStats = {
  doc: CorpusDoc;
  vector: Float64Array;
  tf: Map<string, number>;
  length: number;
};

/**
 * In-memory hybrid index: hashing-trick cosine + BM25 over the fixed corpus.
 * This is the default vector store. It does not call an embedding API.
 */
export class KnowledgeIndex {
  private readonly stats: DocStats[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(docs: CorpusDoc[] = CORPUS) {
    this.stats = docs.map(doc => {
      const list = tokens(doc.title + '\n' + doc.text);
      const tf = new Map<string, number>();
      for (const token of list) tf.set(token, (tf.get(token) ?? 0) + 1);
      return { doc, vector: embed(doc.title + '\n' + doc.text), tf, length: list.length };
    });
    for (const row of this.stats) {
      for (const token of row.tf.keys()) this.df.set(token, (this.df.get(token) ?? 0) + 1);
    }
    const total = this.stats.reduce((sum, row) => sum + row.length, 0);
    this.avgLength = this.stats.length ? total / this.stats.length : 0;
  }

  get size(): number {
    return this.stats.length;
  }

  getById(id: string): CorpusDoc | undefined {
    return this.stats.find(row => row.doc.id === id)?.doc;
  }

  search(query: string, k = 4): SearchHit[] {
    const queryVector = embed(query);
    const queryTerms = [...new Set(contentTokens(query))];
    const raw = this.stats.map(row => {
      const bm25 = this.bm25(row, queryTerms);
      const cos = cosine(queryVector, row.vector);
      return { doc: row.doc, bm25, cosine: cos };
    });
    const maxBm25 = raw.reduce((max, row) => Math.max(max, row.bm25), 0);
    const ranked = raw.map(row => ({
      doc: row.doc,
      cosine: row.cosine,
      bm25: row.bm25,
      score: 0.5 * row.cosine + 0.5 * (maxBm25 > 0 ? row.bm25 / maxBm25 : 0),
    }));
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
