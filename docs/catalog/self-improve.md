---
readme: plugins/self-improve/README.md
---

The harness watching itself: records friction (failed and slow calls, rejected approvals, retries, corrections) and turns recurring signals into proposals you review. Model review off by default.

## Use cases

1. **Find what keeps going wrong**: `mao improve signals` ranks recurring failures and slow calls.
2. **Turn friction into a fix**: `improve.review` drafts proposals; `improve.apply` with confirmation writes one.

## Key settings

1. `self-improve.slowMs`: a call slower than this counts as friction.
