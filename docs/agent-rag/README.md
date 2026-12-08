# Brand visibility agent and eval

Small GEO vertical inside this monorepo: a local agent answers questions about a synthetic brand, **Lumenote**, using a fixed knowledge corpus. It is not a second product and it does not call a paid model unless you opt in.

Package: `packages/agent` (`@geo/agent`).

## What it demonstrates

| Piece | Where | Default behavior |
| --- | --- | --- |
| Knowledge base | `packages/agent/src/corpus.ts` | 22 short documents: metrics, definitions, product facts, one distractor |
| Vector store | `packages/agent/src/index-store.ts` | In-memory hybrid index: hashing-trick cosine + BM25. No download, no API |
| Tool calls | `packages/agent/src/agent.ts` | `remember`, `search_knowledge`, `get_document`, `compute_percentage_gap` |
| Memory | same file, `openSession` | Remembers the focus brand and rewrites "it/its" on the next turn |
| Eval set | `packages/agent/src/eval/dataset.ts` | 43 questions with gold behavior and spans |
| Report | `pnpm --filter @geo/agent eval` | Accuracy, recall, precision, latency, failure cases |

The graded path is `providerMode: local-stub`. `ENABLE_REAL_PROVIDERS` stays false. A live chat-completions call exists only behind `pnpm --filter @geo/agent exec node --import tsx src/cli.ts live`, and it returns before any network call unless `ENABLE_REAL_PROVIDERS=true`, `AGENT_SYNTHESIZER=openai-compatible`, and `AGENT_API_KEY` are all set.

## Run the eval

From the repo root, after `pnpm install`:

```bash
pnpm --filter @geo/agent test
pnpm --filter @geo/agent eval -- --check
pnpm --filter @geo/agent eval -- --check --out packages/agent/reports/latest.json
```

`--check` exits non-zero if accuracy drops below 0.75, fact-slice accuracy drops below 1, mean recall drops below 0.7, or there are no failure cases. CI runs that command. `packages/agent/reports/` is gitignored.

A captured report from the implementation run is [sample-report.md](sample-report.md).

## How to read the report

- **Accuracy** is task success: the behavior (`answer` or `abstain`) matches, every `mustInclude` span is present, and no `mustNotInclude` span leaked. It is not an LLM judge.
- **Recall / precision** compare the documents the agent kept with `relevantDocIds`. Abstain cases with an empty gold set are left out of those means.
- **Tool-call rate** is the share of cases that recorded at least one tool call. The stub searches before it abstains, so this stays at 1.
- **Latency** is in-process time for the case, including setup turns. It is not a network round trip.
- **By category:** `fact`, `definition`, `memory`, `compare`, `tool`, and `abstain` should be 1. `hard` should be 0. Those five misses are the failure analysis: paraphrases and a synonym (`mindshare`) that the lexical stub does not bridge.
- A red `fact` row is a regression. A red `hard` row is the expected gap until a real synthesizer is turned on.

## Load numbers

The same package serves `GET /agent/answer` in a one-process HTTP harness. See [../reliability/LOAD_TEST.md](../reliability/LOAD_TEST.md).

```bash
pnpm --filter @geo/agent loadtest -- --duration 2000 --concurrency 8
```
