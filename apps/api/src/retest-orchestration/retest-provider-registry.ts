import { DeepSeekProvider, LLMProviderRegistry, QwenProvider } from "@geo/llm";

export const RETEST_PROVIDER_REGISTRY = "RETEST_PROVIDER_REGISTRY";

/**
 * Real providers a retest can call, the same set the worker registers. Mock retests keep the
 * deterministic in-process path and are always labeled MOCK_SYNTHETIC, so mock is not listed here.
 */
export function createRetestProviderRegistry(): LLMProviderRegistry {
  return new LLMProviderRegistry().register(new DeepSeekProvider()).register(new QwenProvider());
}
