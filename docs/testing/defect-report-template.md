# Defect report

Copy this into the issue or the PR. Fill every section. Delete the hints in parentheses.

## Title

(One line: area + what broke. Example: "Monitor task create with the same Idempotency-Key inserts a second row".)

## Environment

- Commit:
- Command or URL:
- `NODE_ENV` / `ENABLE_REAL_PROVIDERS` / `PUBLICATION_MODE`:
- Database name (never paste a password or `DATABASE_URL`):

## Severity

(Blocker / major / minor. Blocker means the demo path or CI floor is wrong.)

## Steps

1.
2.
3.

## Expected

## Actual

(Paste the JSON log line or the eval failure block. Remove API keys, cookies, and bearer tokens before pasting.)

## Evidence

- Request id (`x-request-id`) or worker `jobId` / `runId`:
- Eval case id, if this is the agent:
- Screenshot or command output:

## Scope

- First seen:
- Also broken:
- Not broken:

## Notes for the fix

(Suspected layer: API, queue, worker, agent eval. Do not prescribe a patch unless you already proved it.)
