---
work: plan
id: wbsrch4x
workstream: rcjhw814
short: Webtools
audience: internal
---

# Web search follow-ups (2026-12-28)

What the free search indexes change (`plugins/web-tools`, the 13 indexes on by default) left open, found while it was
built. They were rows of the December 7 ledger until main retired it into a pointer at the working plans.

- [ ] `web.fetch` reads the text of a PDF: many papers exist in full only as PDF, so 50 research agents cited abstracts (2026-12-28, for ask epjwx63s). Not in the free-index change, which only touches search; starts once that change is on main ^srchpdf1
- [ ] `web.fetch` keeps the numbers inside formulas: the whole `<math>` element is dropped, though its `alttext` holds the value (`56.7\%`). Failing test: the second half of the abstract of https://arxiv.org/html/2611.25673v1 must read "falls to 56.7%" and "reaches only 68.5%"; add one table cell with a formula, reported too but with no checked address. Reported 2026-12-28, page source read by the reporter, not yet run through `web.fetch` again; starts once the free-index change is on main ^srchmath
- [ ] Free indexes get the query form each answers best: Hacker News needs every word, so long questions find nothing; arXiv answers short quoted phrases better than long word lists; GitHub issues are not searched at all (`in:title is:issue`). Starts once the free-index change is on main, measured on the same questions before and after ^srchwrds
