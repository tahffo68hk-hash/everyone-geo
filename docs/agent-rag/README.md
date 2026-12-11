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

### Retrieval before / after (2026-12-08)

Same 43 questions, extractive reader, 2026-12-08 host. MiniLM raised mean recall from 0.9231 (`hash`) to 0.9487 and left task accuracy at 38/43. That MiniLM number was not stable; see the next section.

### Hard-slice investigation (2026-12-11)

Measured on a Linux 4 vCPU host, Node v22.24.0. Every row below was run at least three times and gave identical per-case results unless it says otherwise.

**1. The MiniLM eval was non-deterministic.** On unchanged `main`, 10 runs gave 38/43 nine times and 37/43 once. The 37 run failed `fact-workflow`, which drops fact accuracy below 1, so `--check` exits non-zero. One run also gave recall 0.9231, and another gave precision 0.7425. The cause is the int8 model: it quantizes activations at run time, and multi-threaded kernels plus padded corpus batches changed document vectors between runs (up to 0.05 per component versus one text at a time). Fix: embed one text per call on one ONNX thread. Corpus init is still about 0.4 s.

**2. Where the five `hard` misses happen.** Each failure in the report now has a `missStage`. `retrieval` means a gold document was not among the kept documents. `reader` means every gold document was kept and the answer step still missed.

| Case | Gold doc rank (MiniLM, full corpus) | Stage | Why |
| --- | --- | --- | --- |
| `hard-trailing` | 12 | retrieval | "trailing the category leader" has no lexical or strong semantic link to the visibility sentence |
| `hard-dominant` | 6 | retrieval | "monitored brand" pulls `lumenote-overview` to the top through BM25 |
| `hard-perception` | 2 (kept) | reader | Gold sentence shares one content word ("export"); the reader required two |
| `hard-zh-paraphrase` | 1 (kept) | reader | 口碑 (reputation) shares no token with the visibility sentence; the gold label (62%) is itself debatable |
| `hard-mindshare` | 2 (kept) | reader | "mindshare gap" needs a synonym (share of voice) and the gap tool; the planner only triggers on "percentage points" |

So under MiniLM, 2 misses are retrieval and 3 are reader.

**3. Local scorers that did not justify a threshold.** Before changing the reader, I checked whether a sentence-level score separates answerable paraphrases from questions that should abstain:

- MiniLM cosine: the correct `hard-perception` sentence scores 0.504. The top sentence for `abstain-revenue` ("Lumenote launched in 2021.") scores 0.665.
- `Xenova/ms-marco-MiniLM-L-6-v2` cross-encoder: wrong top sentences for held-out abstain questions score 4.65 (churn) and 5.04 (founder). Correct held-out paraphrases score 0.12 to 2.85.

A threshold on either score would trade correct abstentions for paraphrase hits, so neither became the gate.

**4. What changed in the reader.**

- Ties on lexical overlap break by the document's retrieval score, not by doc id.
- A brand name alone is not evidence: a sentence must share at least one non-brand content word with the question.
- On dense backends only, when no sentence passes the lexical gate, the reader may return the kept sentence that is closest to the question in MiniLM space. That sentence must still share a non-brand word with the question and have cosine at least 0.4. The `hash` backend skips this.

**5. Held-out set.** `--set holdout` has 15 questions (9 paraphrases, 6 that should abstain). It was written before any reader change and is report-only. Its baseline failures were visible while the brand-name rule was written, so it is a weaker check than a blind set.

| Config | Main 43 | `hard` | Mean recall | Mean precision | Held-out 15 | Latency mean / p95 (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| `main`, MiniLM | 37–38 (varies by run) | 0/5 | 0.9231–0.9487 | 0.7169–0.7425 | n/a | 2.5 / 4.4–6.2 |
| + deterministic embedder | 38 (0.8837) | 0/5 | 0.9487 | 0.7169 | 7 (0.4667) | 2.4 / 4.4 |
| + reader changes (this branch) | 39 (0.907) | 1/5 | 0.9487 | 0.7169 | 8 (0.5333) | 4.0 / 11–13 |
| `hash`, before | 38 (0.8837) | 0/5 | 0.9231 | 0.6955 | 7 (0.4667) | 0.4 / 1.6 |
| `hash`, this branch | 38 (0.8837) | 0/5 | 0.9231 | 0.6955 | 8 (0.5333) | 0.4 / 1.4 |

What moved: `hard-perception` now passes through the dense fallback. On the held-out set, `ho-abstain-founder` ("Who founded Northstar Notes?") now abstains instead of answering "Northstar Notes is the tracked competitor of Lumenote." The dense fallback did not fire on any held-out question. Its cosine floor is 0.4, set before this sweep. 0.3 and 0.5 give the same results on both sets, and 0.6 loses `hard-perception`. The margin is thin, so this is one fixed case, not a tuned paraphrase capability.

What did not move: four of five `hard` items and six of nine held-out paraphrases still fail. `ho-abstain-churn` still answers with the recommendation rate, because "rate" is a real shared word. Recall did not change, because no retrieval code changed. The reader fallback adds latency (sentence vectors are cached per index).

Remaining limits: an extractive reader cannot answer "mindshare gap" or "how dominant is the rival" without synonym knowledge and arithmetic. The opt-in `--llm` path is where that belongs; it has no checked-in score because no paid model was called. Retrieval misses (`hard-trailing`, `hard-dominant`) would need query rewriting or a stronger embedding model, not a reader change.

### Second pass: retrieval fusion, query rewriting, reader variants (2026-12-11)

Goal: fix the two retrieval misses and the remaining reader misses without fitting the 43 questions. Each change was judged end-to-end on the main set and the held-out set, and kept only if it helped without hurting held-out abstention. **None was kept**, apart from the fusion option and the ablation command that measure it.

Fusion ablation (`pnpm --filter @geo/agent ablate`, full report in [fusion-ablation.md](fusion-ablation.md)):

| Fusion | Main | Held-out | Main recall / precision | Held-out recall / precision |
| --- | --- | --- | --- | --- |
| linear α=0.5 (default) | 39/43 | 8/15 | 0.9487 / 0.7169 | 0.8889 / 0.5926 |
| linear α=0.7 | 39/43 | 8/15 | 0.9487 / 0.7874 | 0.8889 / 0.5833 |
| dense only | 39/43 | 8/15 | 0.9744 / 0.7041 | 0.8889 / 0.3148 |
| BM25 only | 38/43 | 8/15 | 0.8718 / 0.6613 | 0.5556 / 0.3611 |
| RRF k=60 | 39/43 | 8/15 | 0.9487 / 0.2553 | 1 / 0.25 |

- No fusion changes task accuracy on either set.
- α=0.7 improves precision on the main set only, so the default stays at 0.5.
- Dense-only scoring brings `hard-dominant`'s gold doc into the kept set (recall 0.9744), but the reader still cannot answer it, and held-out precision halves.
- RRF keeps far more documents, because the reader's keep-cutoff (0.72 of the top score) assumes the linear score scale.

`hard-trailing` was not retrieved by any ranker tried. The best gold rank was 7, from max sentence-level cosine, and that ranker lowered held-out MRR from 0.648 to 0.594.

Query rewriting: resolving role phrases ("the monitored brand", "the rival") to Lumenote / Northstar Notes dropped the main set to 38/43. It turned "Who is the tracked competitor of Lumenote?" into "Who is Northstar Notes of Lumenote?". `hard-dominant` still missed retrieval. Reverted.

Reader variants, both reverted:
- Suffix stemming in the overlap gate: no change on either set or either backend.
- Choosing the semantically closest kept sentence before the lexical gate: no change. For `ho-export-unhappy`, MiniLM's closest sentence is still "Lumenote export supports PDF only."

What this says: the remaining misses are vocabulary gaps. Examples are suggest/recommendation, ship/launched, seat/user, early/position, 口碑/visibility, dominant/share of voice, and trailing/visibility. Neither lexical overlap nor all-MiniLM-L6-v2 bridges them on this corpus. The next real step is a stronger reader (the opt-in `--llm` path) or a stronger embedding model. More tuning of this pipeline is not it.

```bash
pnpm --filter @geo/agent eval -- --check                  # main set, floors enforced
pnpm --filter @geo/agent eval -- --set holdout            # held-out, report only
pnpm --filter @geo/agent eval -- --embedding hash --check # lexical baseline
pnpm --filter @geo/agent ablate                           # fusion ablation, both sets
```

Reports from this branch: [sample-report.md](sample-report.md), [holdout-report.md](holdout-report.md), [fusion-ablation.md](fusion-ablation.md).

## How to read the report

- **Accuracy** is task success: behavior matches, every `mustInclude` span is present, and no `mustNotInclude` span leaked. It is not an LLM judge.
- **Recall / precision** compare the documents the agent kept with `relevantDocIds`. Abstain cases with an empty gold set are left out of those means.
- **Tool-call rate** is the share of cases with at least one tool call. The agent searches before it abstains, so this stays at 1.
- **Latency** is in-process time for the case, including setup turns and local embedding. It is not a chat round trip. `indexInitMs` is model load and document embedding, kept out of the per-case latency.
- **By category:** `fact`, `definition`, `memory`, `compare`, `tool`, and `abstain` should be 1 on the extractive path. `hard` is the paraphrase gap for that reader.
- **Stage** on a failure is `retrieval` (a gold document was not kept) or `reader` (all gold documents were kept). **Reader** on a result is `lexical`, `semantic` (dense fallback), `tool`, or `abstain`.
- A red `fact` row is a regression.

## Load numbers

In-process hashing-trick QPS and the NestJS + Postgres + Redis run are different measurements. See [../reliability/LOAD_TEST.md](../reliability/LOAD_TEST.md).

```bash
pnpm loadtest:agent
pnpm loadtest:api
```
