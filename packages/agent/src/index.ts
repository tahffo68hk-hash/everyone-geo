export { CORPUS, type CorpusDoc } from './corpus';
export { tokens, embed, cosine } from './text';
export {
  createEmbedder, resolveEmbeddingBackend, minilmCacheDir,
  type EmbeddingBackendName, type EmbeddingInfo, type Embedder,
} from './embeddings';
export { KnowledgeIndex, type SearchHit } from './index-store';
export {
  BrandAgent, openSession, detectBrand, rewriteWithMemory,
  type AgentResult, type MemoryState, type ToolCallRecord,
} from './agent';
export { EVAL_CASES, type EvalCase, type EvalCategory } from './eval/dataset';
export {
  runEval, gradeCase, formatEvalMarkdown, assertEvalFloors, looksLikeAbstain, EVAL_FLOORS,
  type EvalReport, type CaseResult, type SynthesisMode,
} from './eval/run';
export { runLoadTest, formatLoadMarkdown, type LoadReport } from './loadtest';
export { resolveSynthesizerMode, buildChatRequest, completeChat } from './synthesizer';
