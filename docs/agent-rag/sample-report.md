# Brand visibility agent eval

Generated: 2026-12-08T14:53:11.087Z
Provider mode: extractive
Synthesis: extractive (no chat model was called)
Embedding: minilm (Xenova/all-MiniLM-L6-v2, 384 dimensions)
Chat-completion calls: 0
Index init: 343.2 ms
Corpus documents: 22

## Summary

| Metric | Value |
| --- | --- |
| Cases | 43 |
| Task success | 38/43 |
| Accuracy | 0.8837 |
| Mean recall | 0.9487 (39 judged cases) |
| Mean precision | 0.7041 |
| Tool-call rate | 1 |
| Latency mean / p50 / p95 / max (ms) | 2.563 / 1.669 / 6.686 / 9.373 |

Recall and precision use the documents the agent kept (adaptive cutoff, max 8 on compare and percentage-point questions). Abstain cases with an empty gold set are not included in the retrieval means.

## By category

| Category | Passed | Accuracy |
| --- | --- | --- |
| fact | 23/23 | 1 |
| definition | 5/5 | 1 |
| memory | 3/3 | 1 |
| compare | 1/1 | 1 |
| tool | 2/2 | 1 |
| abstain | 4/4 | 1 |
| hard | 0/5 | 0 |

## Failure cases

### hard-trailing

- Question: Which option is trailing the category leader?
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 62 percent
- Actual (abstain): I don't have evidence in the knowledge base for that.
- Retrieved: lumenote-overview
- Tools: search_knowledge
- Latency: 1.354 ms

### hard-dominant

- Question: How dominant is the rival relative to the monitored brand?
- Why: A retrieved sentence was returned, but it does not contain the gold span.
- Reasons: missing: 41 percent
- Actual (answer): The monitored brand name is Lumenote.
- Retrieved: lumenote-overview
- Tools: search_knowledge
- Latency: 1.472 ms

### hard-perception

- Question: Is the export story hurting perception?
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 4 negative mentions
- Actual (abstain): I don't have evidence in the knowledge base for that.
- Retrieved: lumenote-export, lumenote-sentiment
- Tools: search_knowledge
- Latency: 1.31 ms

### hard-zh-paraphrase

- Question: 这家笔记厂商口碑怎么样？
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 62%
- Actual (abstain): I don't have evidence in the knowledge base for that.
- Retrieved: lumenote-visibility-zh, lumenote-sov, def-sov, lumenote-visibility
- Tools: search_knowledge, search_knowledge
- Latency: 3.587 ms

### hard-mindshare

- Question: What is the mindshare gap?
- Why: Retrieval ran, then no sentence cleared the overlap threshold. Extractive synthesis does not paraphrase, so unseen wording abstains.
- Reasons: behavior: expected answer, got abstain; missing: 13 percentage points
- Actual (abstain): I don't have evidence in the knowledge base for that.
- Retrieved: northstar-visibility, lumenote-sov, workflow, northstar-overview
- Tools: search_knowledge, search_knowledge
- Latency: 6.284 ms

## How to read this

- Accuracy is exact gold-span and behavior match, not a model judge.
- `extractive` copies a retrieved sentence or a tool template. It does not call an LLM, even if ENABLE_REAL_PROVIDERS is set. Opt in with `eval --llm`.
- Embedding cosine is hybridized with BM25. `minilm` is local ONNX. `hash` is the hashing-trick baseline. `openai` is the only paid embedding backend.
- `hard` items are paraphrases. Extractive synthesis can still miss them when no retrieved sentence contains the gold span.
- Fact, definition, memory, compare, tool, and abstain should stay green on the extractive path. A drop there is a regression.
