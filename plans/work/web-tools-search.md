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

- [x] `web.fetch` reads the text of a PDF, page by page: papers that exist only as PDF were cited from abstracts (ask epjwx63s). Done 2026-12-30: tests in `plugins/web-tools/test/pdf-text.test.ts`. ^srchpdf1
- [x] `web.fetch` keeps the numbers inside formulas: the whole `<math>` element is dropped, though its `alttext` holds the value (`56.7\%`). Failing test: the second half of the abstract of https://arxiv.org/html/2611.25673v1 must read "falls to 56.7%" and "reaches only 68.5%"; one table cell with a formula too. Reported and done 2026-12-28: tests in `plugins/web-tools/test/web-tools.test.ts`, and the converter run on that page gives both phrases. ^srchmath
- [ ] `web.fetch` keeps the text drawn inside an `<svg>`: the whole element is dropped, so table cells drawn as coloured bars come out empty (the "Claude Opus 5 (Max)" row of Table 2 in https://arxiv.org/html/2611.25673v1). Found 2026-12-28 while checking the formula fix, not part of it; must not bring back the words of icons and charts; starts after the query-form item ^srchsvgt
- [x] Free indexes get the query form each answers best: Hacker News, OpenAlex and arXiv take the meaningful words (arXiv as `all:<word>` joined with AND); Hacker News as optional words too; GitHub issues takes the first three, in the title, most reactions first; Stack Exchange sorts by relevance (`/similar` for two words, `/search/advanced` for one); npm stays within 64 characters. Done 2026-12-30: tests in `plugins/web-tools/test/free-indexes.test.ts`. ^srchwrds
