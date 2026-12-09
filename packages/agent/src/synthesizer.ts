export type SynthesizerMode = 'extractive' | 'openai-compatible';

export function resolveSynthesizerMode(env: NodeJS.ProcessEnv = process.env): SynthesizerMode {
  if (env.ENABLE_REAL_PROVIDERS === 'true' && env.AGENT_SYNTHESIZER === 'openai-compatible') {
    return 'openai-compatible';
  }
  return 'extractive';
}

export type ChatRequest = {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
};

/**
 * Builds one chat-completions request.
 * The default graded eval does not call this. `cli.ts eval --llm` and `cli.ts live` do,
 * and both still require ENABLE_REAL_PROVIDERS, AGENT_SYNTHESIZER, and AGENT_API_KEY.
 */
export function buildChatRequest(input: {
  env?: NodeJS.ProcessEnv;
  question: string;
  passages: { id: string; text: string }[];
}): ChatRequest {
  const env = input.env ?? process.env;
  if (env.ENABLE_REAL_PROVIDERS !== 'true') throw new Error('REAL_PROVIDERS_DISABLED');
  if (env.AGENT_SYNTHESIZER !== 'openai-compatible') throw new Error('AGENT_SYNTHESIZER_NOT_ENABLED');
  const key = env.AGENT_API_KEY?.trim();
  if (!key) throw new Error('AGENT_API_KEY_MISSING');
  const base = (env.AGENT_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = env.AGENT_MODEL?.trim() || 'gpt-4o-mini';
  const passages = input.passages.map(row => `[${row.id}] ${row.text}`).join('\n\n');
  return {
    url: `${base}/chat/completions`,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content: 'Answer only from the passages. If they do not support an answer, say you do not know. Do not invent metrics.',
        },
        { role: 'user', content: `Passages:\n${passages}\n\nQuestion: ${input.question}` },
      ],
    }),
  };
}

export async function completeChat(input: {
  env?: NodeJS.ProcessEnv;
  question: string;
  passages: { id: string; text: string }[];
  allowNetwork: boolean;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  if (!input.allowNetwork) throw new Error('NETWORK_NOT_ALLOWED');
  const request = buildChatRequest(input);
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`PROVIDER_HTTP_${response.status}`);
  const payload = await response.json() as { choices?: { message?: { content?: string } }[] };
  const text = payload.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('PROVIDER_INVALID_RESPONSE');
  return text;
}
