# @geo/agent

Local brand-visibility agent (tools, session memory, hybrid retrieval) and a fixed 43-question eval. No paid API on the default path.

How to run the eval and read the report: [docs/agent-rag/README.md](../../docs/agent-rag/README.md).

```bash
pnpm --filter @geo/agent test
pnpm --filter @geo/agent eval -- --check
pnpm --filter @geo/agent loadtest
```
