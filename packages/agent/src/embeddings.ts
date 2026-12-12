import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { embed as hashEmbed } from './text';

export type EmbeddingBackendName = 'minilm' | 'hash' | 'openai';

export type EmbeddingInfo = {
  backend: EmbeddingBackendName;
  model: string;
  dims: number;
};

export type Embedder = EmbeddingInfo & {
  embed(text: string): Promise<Float64Array>;
  embedMany(texts: string[]): Promise<Float64Array[]>;
};

const MINILM_MODEL = 'Xenova/all-MiniLM-L6-v2';
const HASH_MODEL = 'fnv1a-hashing-trick-128';
const DEFAULT_OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';

export function resolveEmbeddingBackend(env: NodeJS.ProcessEnv = process.env): EmbeddingBackendName {
  const raw = (env.EMBEDDING_BACKEND ?? 'minilm').trim().toLowerCase();
  if (raw === 'minilm' || raw === 'local') return 'minilm';
  if (raw === 'hash' || raw === 'hashing-trick') return 'hash';
  if (raw === 'openai' || raw === 'openai-compatible') return 'openai';
  throw new Error(`UNKNOWN_EMBEDDING_BACKEND:${raw}`);
}

export function embeddingModelName(backend: EmbeddingBackendName, env: NodeJS.ProcessEnv = process.env): string {
  if (backend === 'hash') return HASH_MODEL;
  if (backend === 'minilm') return MINILM_MODEL;
  return env.EMBEDDING_MODEL?.trim() || DEFAULT_OPENAI_EMBEDDING_MODEL;
}

export async function createEmbedder(options: {
  backend?: EmbeddingBackendName;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
} = {}): Promise<Embedder> {
  const env = options.env ?? process.env;
  const backend = options.backend ?? resolveEmbeddingBackend(env);
  if (backend === 'hash') return hashEmbedder();
  if (backend === 'minilm') return minilmEmbedder();
  return openAiEmbedder(env, options.fetchImpl ?? fetch);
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

type FeatureOutput = { data: ArrayLike<number>; dims?: number[] };

type FeatureExtractor = (input: string | string[], options: { pooling: 'mean'; normalize: boolean }) => Promise<FeatureOutput>;

let minilmPromise: Promise<Embedder> | null = null;

export function minilmCacheDir(): string {
  return join(__dirname, '..', '.cache', 'huggingface');
}

async function minilmEmbedder(): Promise<Embedder> {
  if (!minilmPromise) minilmPromise = loadMinilm().catch(error => {
    minilmPromise = null;
    throw error;
  });
  return minilmPromise;
}

async function loadMinilm(): Promise<Embedder> {
  const cacheDir = minilmCacheDir();
  mkdirSync(cacheDir, { recursive: true });
  let imported: {
    pipeline: (task: string, model: string, options: {
      dtype: 'q8';
      session_options: { intraOpNumThreads: number; interOpNumThreads: number };
    }) => Promise<FeatureExtractor>;
    env: { cacheDir: string };
  };
  try {
    imported = await import('@huggingface/transformers') as typeof imported;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'import failed';
    throw new Error(`MINILM_UNAVAILABLE: ${message}`);
  }
  imported.env.cacheDir = cacheDir;
  let extractor: FeatureExtractor;
  try {
    // The int8 model quantizes activations at run time. Multi-threaded kernels and padded batches
    // both made vectors differ between runs, which flipped eval cases near a cutoff.
    extractor = await imported.pipeline('feature-extraction', MINILM_MODEL, {
      dtype: 'q8',
      session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'model load failed';
    throw new Error(`MINILM_UNAVAILABLE: ${message}`);
  }
  let dims = 0;
  async function embedMany(texts: string[]): Promise<Float64Array[]> {
    const vectors: Float64Array[] = [];
    for (const text of texts) {
      const [vector] = splitVectors(await extractor(text, { pooling: 'mean', normalize: true }), 1);
      if (!dims) dims = vector.length;
      if (vector.length !== dims) throw new Error('MINILM_DIM_MISMATCH');
      vectors.push(vector);
    }
    return vectors;
  }
  const probe = await embedMany(['lumenote']);
  dims = probe[0]?.length ?? 0;
  if (dims < 32) throw new Error(`MINILM_DIM_MISMATCH:${dims}`);
  return {
    backend: 'minilm',
    model: MINILM_MODEL,
    get dims() { return dims; },
    async embed(text: string) {
      const [vector] = await embedMany([text]);
      return vector;
    },
    embedMany,
  };
}

function splitVectors(output: FeatureOutput, count: number): Float64Array[] {
  const data = output.data;
  const width = output.dims && output.dims.length >= 2
    ? output.dims[output.dims.length - 1]
    : Math.floor(data.length / count);
  if (!width || width * count !== data.length) {
    throw new Error(`MINILM_OUTPUT_SHAPE:${output.dims?.join('x') ?? 'unknown'}:${data.length}`);
  }
  const vectors: Float64Array[] = [];
  for (let i = 0; i < count; i++) {
    const start = i * width;
    const slice = data instanceof Float32Array || data instanceof Float64Array
      ? data.subarray(start, start + width)
      : Array.prototype.slice.call(data, start, start + width);
    vectors.push(Float64Array.from(slice));
  }
  return vectors;
}

function openAiEmbedder(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Embedder {
  if (env.ENABLE_REAL_PROVIDERS !== 'true') throw new Error('REAL_PROVIDERS_DISABLED');
  const key = (env.EMBEDDING_API_KEY ?? env.AGENT_API_KEY)?.trim();
  if (!key) throw new Error('EMBEDDING_API_KEY_MISSING');
  const base = (env.EMBEDDING_BASE_URL?.trim() || env.AGENT_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = embeddingModelName('openai', env);
  let dims = 0;
  async function embedMany(texts: string[]): Promise<Float64Array[]> {
    if (!texts.length) return [];
    const response = await fetchImpl(`${base}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, input: texts }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`EMBEDDING_HTTP_${response.status}`);
    const payload = await response.json() as { data?: { index?: number; embedding?: number[] }[] };
    const rows = [...(payload.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (rows.length !== texts.length || rows.some(row => !row.embedding?.length)) throw new Error('EMBEDDING_INVALID_RESPONSE');
    const vectors = rows.map(row => Float64Array.from(row.embedding ?? []));
    dims = vectors[0].length;
    return vectors;
  }
  return {
    backend: 'openai',
    model,
    get dims() { return dims; },
    async embed(text: string) {
      const [vector] = await embedMany([text]);
      return vector;
    },
    embedMany,
  };
}
