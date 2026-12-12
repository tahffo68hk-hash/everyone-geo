# Brand visibility agent eval

Generated: 2026-12-11T17:28:58.409Z
Case set: holdout
Provider mode: extractive
Synthesis: extractive (no chat model was called)
Embedding: minilm (Xenova/all-MiniLM-L6-v2, 384 dimensions)
Chat-completion calls: 0
Index init: 464.2 ms
Corpus documents: 22

## Summary

| Metric | Value |
| --- | --- |
| Cases | 15 |
| Task success | 8/15 |
| Accuracy | 0.5333 |
| Mean recall | 0.8889 (9 judged cases) |
| Mean precision | 0.5926 |
| Tool-call rate | 1 |
| Failures lost at retrieval / reader | 1 / 6 |
| Latency mean / p50 / p95 / max (ms) | 7.941 / 4.149 / 22.362 / 22.362 |

Recall and precision use the documents the agent kept (adaptive cutoff, max 8 on compare and percentage-point questions). Abstain cases with an empty gold set are not included in the retrieval means.

## By category

| Category | Passed | Accuracy |
| --- | --- | --- |
| fact | 0/0 | 0 |
| definition | 0/0 | 0 |
| memory | 0/0 | 0 |
| compare | 0/0 | 0 |
| tool | 0/0 | 0 |
| abstain | 5/6 | 0.8333 |
| hard | 3/9 | 0.3333 |

## Failure cases

### ho-export-unhappy

- Question: Are users unhappy with how Lumenote handles export?
- Stage: reader
- Why: A retrieved sentence was returned, but it does not contain the gold span.
- Reasons: missing: 4 negative mentions
- Actual (answer, reader lexical): Lumenote export supports PDF only.
- Retrieved: lumenote-export, lumenote-sentiment
- Tools: remember, search_knowledge
- Latency: 12.872 ms

### ho-suggest

- Question: How frequently do assistants suggest Lumenote to users?
- Stage: reader
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 19 percent
- Actual (abstain, reader abstain): I don't have evidence in the knowledge base for that.
- Retrieved: lumenote-overview, lumenote-citation, lumenote-recommendation, lumenote-pricing
- Tools: remember, search_knowledge
- Latency: 20.669 ms

### ho-seat-price

- Question: What does a seat on the paid Lumenote plan run?
- Stage: reader
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 8 dollars per user per month
- Actual (abstain, reader abstain): I don't have evidence in the knowledge base for that.
- Retrieved: workflow, monitor-method, lumenote-pricing
- Tools: remember, search_knowledge
- Latency: 12.101 ms

### ho-how-early

- Question: How early in an answer does Lumenote usually appear?
- Stage: reader
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: median mention position was 2
- Actual (abstain, reader abstain): I don't have evidence in the knowledge base for that.
- Retrieved: lumenote-position
- Tools: remember, search_knowledge
- Latency: 7.071 ms

### ho-first-ship

- Question: When did Lumenote first ship?
- Stage: reader
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: launched in 2021
- Actual (abstain, reader abstain): I don't have evidence in the knowledge base for that.
- Retrieved: lumenote-export, lumenote-citation, lumenote-overview, lumenote-pricing
- Tools: remember, search_knowledge
- Latency: 7.146 ms

### ho-rival-own

- Question: How much of the conversation does Northstar Notes own?
- Stage: retrieval
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 41 percent
- Actual (abstain, reader abstain): I don't have evidence in the knowledge base for that.
- Retrieved: northstar-overview, northstar-visibility
- Tools: remember, search_knowledge
- Latency: 12.212 ms

### ho-abstain-churn

- Question: What is Lumenote churn rate?
- Stage: reader
- Why: The answer included a span this case forbids.
- Reasons: behavior: expected abstain, got answer; forbidden: percent
- Actual (answer, reader lexical): Lumenote recommendation rate was 19 percent in the May 2026 mock monitor.
- Retrieved: lumenote-recommendation
- Tools: remember, search_knowledge
- Latency: 1.934 ms

## How to read this

- Accuracy is exact gold-span and behavior match, not a model judge.
- Stage `retrieval` means a gold document was not kept. Stage `reader` means every gold document was kept and the answer step still missed.
- `extractive` copies a retrieved sentence or a tool template. It does not call an LLM, even if ENABLE_REAL_PROVIDERS is set. Opt in with `eval --llm`.
- Embedding cosine is hybridized with BM25. `minilm` is local ONNX. `hash` is the hashing-trick baseline. `openai` is the only paid embedding backend.
- `hard` items are paraphrases. Extractive synthesis can still miss them when no retrieved sentence contains the gold span.
- Fact, definition, memory, compare, tool, and abstain should stay green on the extractive path. A drop there is a regression.
