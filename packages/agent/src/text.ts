/** Local tokenizer for the brand-visibility corpus. English words plus CJK unigrams and bigrams. */
const STOP = new Set(
  'a an the of in is was were for to and or on at by this that what how about does do did from with be as are which who when where into over after before per it its their they'.split(' '),
);

export function tokens(text: string): string[] {
  const norm = text.toLowerCase().normalize('NFKC');
  const latin = norm.match(/[a-z0-9]+/g) ?? [];
  const cjk = norm.match(/[\u4e00-\u9fff]/g) ?? [];
  const bigrams: string[] = [];
  for (let i = 0; i < cjk.length - 1; i++) bigrams.push(cjk[i] + cjk[i + 1]);
  return [...latin, ...cjk, ...bigrams];
}

export function contentTokens(text: string): string[] {
  return tokens(text).filter(token => !STOP.has(token));
}

export function sentences(text: string): string[] {
  const urls: string[] = [];
  const masked = text.replace(/https?:\/\/\S+/g, url => {
    urls.push(url);
    return `URLTOKEN${urls.length - 1}`;
  });
  return masked.split(/(?<=[。！？.!?])\s*/u).map(part => part.trim().replace(/URLTOKEN(\d+)/g, (_match, index: string) => {
    const url = urls[Number(index)] ?? '';
    return url.replace(/[。！？.!?]+$/u, '');
  })).filter(Boolean);
}

export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Hashing-trick embedding. Deterministic, no model download, no network. */
export function embed(text: string, dims = 128): Float64Array {
  const vector = new Float64Array(dims);
  for (const token of tokens(text)) {
    const hash = fnv1a(token);
    vector[hash % dims] += (hash & 1) === 0 ? 1 : -1;
  }
  return vector;
}

export function cosine(left: Float64Array, right: Float64Array): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i++) {
    dot += left[i] * right[i];
    leftNorm += left[i] * left[i];
    rightNorm += right[i] * right[i];
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

export function overlap(question: string, sentence: string): number {
  const haystack = new Set(contentTokens(sentence));
  const seen = new Set<string>();
  let score = 0;
  for (const token of contentTokens(question)) {
    if (seen.has(token) || !haystack.has(token)) continue;
    seen.add(token);
    score += 1;
  }
  return score;
}
