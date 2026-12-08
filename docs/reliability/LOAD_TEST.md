# Load test: brand-visibility answer path

Chosen path: the local agent answer, in-process and behind `GET /agent/answer` on a one-process Node HTTP server. The server is started by the script. It does not need Postgres, Redis, or an API key.

```bash
pnpm --filter @geo/agent loadtest -- --duration 2000 --concurrency 8
```

The script prints a markdown table and a JSON object. Change `--duration` (milliseconds) and `--concurrency` to repeat the run. CI does not gate on these numbers; latency moves with the machine.

## Recorded run

| | |
| --- | --- |
| When | 2026-12-08 |
| Host | Linux, 4 vCPU (`Intel(R) Xeon(R) Processor`), 16 GB, Node v22.23.5 |
| Duration | 2000 ms |
| HTTP concurrency | 8 |
| Question | What was Lumenote visibility in the May 2026 mock monitor? |
| Errors | 0 |

| Path | QPS | P50 | P95 | Requests |
| --- | --- | --- | --- | --- |
| In-process `answer()` | 36558 | 0.025 ms | 0.034 ms | 73118 |
| HTTP `GET /agent/answer` | 5226 | 1.223 ms | 3.044 ms | 10460 |

The in-process loop is a tight call over a 22-document index, so that QPS is a CPU microbenchmark, not a NestJS figure. The HTTP row is the same synchronous handler on one event loop: extra concurrency queues on that thread, which is why P95 rises from 0.034 ms to 3.044 ms while QPS drops. Re-run the command on the machine you want to quote.
