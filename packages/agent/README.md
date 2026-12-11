# @geo/agent

Local GEO brand-visibility agent: tools, session memory, hybrid retrieval, and a fixed 43-question eval.

Default retrieval is local ONNX **all-MiniLM-L6-v2** (`Xenova/all-MiniLM-L6-v2`, one text per call on one thread so runs are reproducible) plus BM25. The hashing-trick index remains `--embedding hash`. The graded answer is extractive unless you pass `--llm`. Each failure is tagged `retrieval` or `reader`. `--set holdout` runs 15 report-only questions. That flag does not call a provider unless `ENABLE_REAL_PROVIDERS=true`, `AGENT_SYNTHESIZER=openai-compatible`, and `AGENT_API_KEY` are set.

How to read the two paths: [docs/agent-rag/README.md](../../docs/agent-rag/README.md). Nest and database load: [docs/reliability/LOAD_TEST.md](../../docs/reliability/LOAD_TEST.md).

```bash
pnpm --filter @geo/agent test
pnpm --filter @geo/agent eval -- --check
pnpm --filter @geo/agent eval -- --embedding hash --check
pnpm --filter @geo/agent eval -- --set holdout
pnpm --filter @geo/agent ablate
pnpm --filter @geo/agent loadtest
```
