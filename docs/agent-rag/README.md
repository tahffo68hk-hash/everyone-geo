# Brand visibility agent and eval

Small GEO vertical inside this monorepo: a local agent answers questions about a synthetic brand, **Lumenote**, using a fixed knowledge corpus. It is not a second product. The default path does not call a paid model.

Package: `packages/agent` (`@geo/agent`).

## Two eval paths

| Path | Command | Calls a chat model? | What a green run proves | What it does not prove |
| --- | --- | --- | --- | --- |
| Offline extractive (CI) | `pnpm eval:agent` | No. `networkCalls` is 0 even if `ENABLE_REAL_PROVIDERS=true` | Tool use, session memory, hybrid retrieval, and exact gold-span answers on 43 questions | That an LLM wrote or judged the answer |
| Opt-in chat completion | `eval --llm` with the env flags below | Yes. One chat-completion per question | The graded string is the model text. Span checks still apply | That the offline CI run used a model. There is no checked-in live score |

`--llm` without the flags exits non-zero before any HTTP call and does not write a report. CI does not pass `--llm`.

### Offline command

```bash
pnpm --filter @geo/agent test
pnpm eval:agent
# same as: pnpm --filter @geo/agent eval -- --check
pnpm --filter @geo/agent eval -- --check --out packages/agent/reports/latest.json
```

`--check` exits non-zero if accuracy drops below 0.75, fact-slice accuracy drops below 1, mean recall drops below 0.7, there are no failure cases, or the extractive path recorded a chat call. `packages/agent/reports/` is gitignored.

The captured offline report is [sample-report.md](sample-report.md) and [sample-report.json](sample-report.json). The JSON sample omits the per-case `results` array. `--out` writes that array too.

### Real LLM command

No live key is stored in this repo, so there is no checked-in "real model" accuracy. Run it yourself. Any OpenAI-compatible chat endpoint works (OpenAI, DeepSeek, a local server). The key stays in the environment.

```bash
ENABLE_REAL_PROVIDERS=true \
AGENT_SYNTHESIZER=openai-compatible \
AGENT_API_KEY="$AGENT_API_KEY" \
AGENT_BASE_URL=https://api.openai.com/v1 \
AGENT_MODEL=gpt-4o-mini \
pnpm --filter @geo/agent eval -- --llm --out packages/agent/reports/llm.json
```

DeepSeek example: `AGENT_BASE_URL=https://api.deepseek.com` and `AGENT_MODEL=deepseek-chat`. The client appends `/chat/completions`.

Expected report shape (placeholders are not a measurement):

```json
{
  "generatedAt": "<ISO timestamp>",
  "providerMode": "openai-compatible",
  "synthesis": "openai-compatible",
  "embedding": { "backend": "minilm", "model": "Xenova/all-MiniLM-L6-v2", "dims": 384 },
  "networkCalls": 43,
  "indexInitMs": "<number>",
  "corpusDocs": 22,
  "cases": 43,
  "passed": "<number>",
  "accuracy": "<gold-span accuracy of the model text>",
  "retrieval": { "judgedCases": 39, "meanRecall": "<number>", "meanPrecision": "<number>" },
  "toolCallRate": 1,
  "latencyMs": { "mean": "<number>", "p50": "<number>", "p95": "<number>", "max": "<number>" },
  "byCategory": {},
  "failures": [],
  "results": []
}
```

`networkCalls` equals the case count when every question reached the provider. `accuracy` is still exact `mustInclude` / `mustNotInclude` / behavior match, not an LLM judge. Retrieval ids come from the local tools. The model only replaces the answer string. Citations stay on the tool path.

The CI fixture for this wiring is the unit test that stubs `fetch` to return `I do not know`. That report is `providerMode: openai-compatible`, `networkCalls: 43`, and fact accuracy below 1, because the stub abstains. It is not a provider score.

## Embeddings

Default backend is local **all-MiniLM-L6-v2** (ONNX int8, 384 dimensions, mean pooling, L2-normalized) via `@huggingface/transformers`, model id `Xenova/all-MiniLM-L6-v2`. The first run downloads it into `packages/agent/.cache/` (gitignored). No API key. CI caches that directory.

Hybrid score is `0.5 * cosine + 0.5 * normalized BM25`. BM25 still carries exact lexical hits, including Chinese tokens. MiniLM is what moves paraphrases.

| `EMBEDDING_BACKEND` or `--embedding` | What it is | Network |
| --- | --- | --- |
| `minilm` (default) | Local ONNX MiniLM | Model download on first use only |
| `hash` | FNV-1a hashing-trick, 128 dimensions | None |
| `openai` | `POST /embeddings` | Only with `ENABLE_REAL_PROVIDERS=true` and `EMBEDDING_API_KEY` or `AGENT_API_KEY` |

```bash
pnpm --filter @geo/agent eval -- --embedding hash --check
EMBEDDING_BACKEND=openai ENABLE_REAL_PROVIDERS=true EMBEDDING_API_KEY=... \
  pnpm --filter @geo/agent eval -- --embedding openai
```

`openai` is off unless you set the backend. A missing flag throws `REAL_PROVIDERS_DISABLED` instead of silently using MiniLM.

### Retrieval before / after

Same 43 questions, extractive reader, this host (Linux, 4 vCPU, Node v22.23.5), 2026-12-08. Task accuracy does not move: the reader still copies a sentence or abstains, and the five `hard` paraphrases do not contain the gold span in the chosen sentence. Recall does move, because MiniLM keeps a semantic hit that the hashing-trick expansion used to drop.

| Backend | Accuracy | Mean recall | Mean precision | Latency mean / p95 | Index init |
| --- | --- | --- | --- | --- | --- |
| `hash` (baseline) | 0.8837 (38/43) | 0.9231 | 0.6955 | 0.300 / 1.254 ms | 1.7 ms |
| `minilm` (default) | 0.8837 (38/43) | 0.9487 | 0.7041 | 2.563 / 6.686 ms | 343.2 ms |

Direct check, not the full agent: `这家笔记厂商口碑怎么样？` ranks `lumenote-visibility-zh` first under MiniLM and not under the hashing trick. The extractive reader still abstains, so that case stays in the failure list. Fact, definition, memory, compare, tool, and abstain stay at 1 on both backends.

## How to read the report

- **Accuracy** is task success: behavior matches, every `mustInclude` span is present, and no `mustNotInclude` span leaked. It is not an LLM judge.
- **Recall / precision** compare the documents the agent kept with `relevantDocIds`. Abstain cases with an empty gold set are left out of those means.
- **Tool-call rate** is the share of cases with at least one tool call. The agent searches before it abstains, so this stays at 1.
- **Latency** is in-process time for the case, including setup turns and local embedding. It is not a chat round trip. `indexInitMs` is model load and document embedding, kept out of the per-case latency.
- **By category:** `fact`, `definition`, `memory`, `compare`, `tool`, and `abstain` should be 1 on the extractive path. `hard` is the paraphrase gap for that reader.
- A red `fact` row is a regression.

## Load numbers

In-process hashing-trick QPS and the NestJS + Postgres + Redis run are different measurements. See [../reliability/LOAD_TEST.md](../reliability/LOAD_TEST.md).

```bash
pnpm loadtest:agent
pnpm loadtest:api
```
