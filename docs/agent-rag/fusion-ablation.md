# Retrieval fusion ablation

MiniLM, extractive reader, no chat model. Every row is the full agent eval with only the fusion changed.

| Fusion | Set | Passed | Hard | Abstain | Recall | Precision | Lost at retrieval / reader |
| --- | --- | --- | --- | --- | --- | --- | --- |
| linear alpha=0.5 (default) | main | 39/43 | 1/5 | 4/4 | 0.9487 | 0.7169 | 2 / 2 |
| linear alpha=0.5 (default) | holdout | 8/15 | 3/9 | 5/6 | 0.8889 | 0.5926 | 1 / 6 |
| linear alpha=0.7 | main | 39/43 | 1/5 | 4/4 | 0.9487 | 0.7874 | 2 / 2 |
| linear alpha=0.7 | holdout | 8/15 | 3/9 | 5/6 | 0.8889 | 0.5833 | 1 / 6 |
| dense only (alpha=1) | main | 39/43 | 1/5 | 4/4 | 0.9744 | 0.7041 | 1 / 3 |
| dense only (alpha=1) | holdout | 8/15 | 3/9 | 5/6 | 0.8889 | 0.3148 | 1 / 6 |
| BM25 only (alpha=0) | main | 38/43 | 0/5 | 4/4 | 0.8718 | 0.6613 | 5 / 0 |
| BM25 only (alpha=0) | holdout | 8/15 | 3/9 | 5/6 | 0.5556 | 0.3611 | 4 / 3 |
| RRF k=60 | main | 39/43 | 1/5 | 4/4 | 0.9487 | 0.2553 | 2 / 2 |
| RRF k=60 | holdout | 8/15 | 3/9 | 5/6 | 1 | 0.25 | 0 / 7 |

## Failures per row

- linear alpha=0.5 (default), main: hard-trailing, hard-dominant, hard-zh-paraphrase, hard-mindshare
- linear alpha=0.5 (default), holdout: ho-export-unhappy, ho-suggest, ho-seat-price, ho-how-early, ho-first-ship, ho-rival-own, ho-abstain-churn
- linear alpha=0.7, main: hard-trailing, hard-dominant, hard-zh-paraphrase, hard-mindshare
- linear alpha=0.7, holdout: ho-export-unhappy, ho-suggest, ho-seat-price, ho-how-early, ho-first-ship, ho-rival-own, ho-abstain-churn
- dense only (alpha=1), main: hard-trailing, hard-dominant, hard-zh-paraphrase, hard-mindshare
- dense only (alpha=1), holdout: ho-export-unhappy, ho-suggest, ho-seat-price, ho-how-early, ho-first-ship, ho-rival-own, ho-abstain-churn
- BM25 only (alpha=0), main: hard-trailing, hard-dominant, hard-perception, hard-zh-paraphrase, hard-mindshare
- BM25 only (alpha=0), holdout: ho-export-unhappy, ho-suggest, ho-seat-price, ho-how-early, ho-first-ship, ho-rival-own, ho-abstain-churn
- RRF k=60, main: hard-trailing, hard-dominant, hard-zh-paraphrase, hard-mindshare
- RRF k=60, holdout: ho-export-unhappy, ho-suggest, ho-seat-price, ho-how-early, ho-first-ship, ho-rival-own, ho-abstain-churn

Wrote /tmp/ev/ablate.json
