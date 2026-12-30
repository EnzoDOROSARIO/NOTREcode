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
- [x] `web.fetch` keeps the text drawn inside an `<svg>`: the whole element was dropped, so table cells drawn as coloured bars came out empty (the "Claude Opus 5 (Max)" row of Table 2 in https://arxiv.org/html/2611.25673v1). Its text boxes of one to three are kept, a chart of more is dropped as before; icon titles and `<text>` stay out. Found 2026-12-28 while checking the formula fix. Done 2026-12-30: tests in `plugins/web-tools/test/web-tools.test.ts`. ^srchsvgt
- [ ] `web.fetch` keeps the line breaks of code listings on arXiv: they are spans, not `<pre>`, so a listing reads as one long line. Found 2026-12-30 while checking the text boxes; starts when somebody needs code from papers ^srchnwyn
- [x] Free indexes get the query form each answers best: Hacker News, OpenAlex and arXiv take the meaningful words (arXiv as `all:<word>` joined with AND); Hacker News as optional words too; GitHub issues takes the first three, in the title, most reactions first; Stack Exchange sorts by relevance (`/similar` for two words, `/search/advanced` for one); npm stays within 64 characters. Done 2026-12-30: tests in `plugins/web-tools/test/free-indexes.test.ts`. ^srchwrds
- [x] The recorded output `plugins/web-tools/artifacts/generated/web.providers.txt` lists the GitHub issues index; nothing on main refreshes it by itself. Done 2026-12-30: recorded by its writer (`proofs:generate`, commands only, no browser needed) on a fleet host, run `207da7139fd01f6b`. ^srchprvd
