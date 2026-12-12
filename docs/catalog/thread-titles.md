---
readme: plugins/thread-titles/README.md
---

Names each new thread in a few words after its first answer, so a long list of parallel threads reads as what each one is about instead of the first line someone typed. The cheapest model the installation can call writes the title; a title a person typed is never replaced. Off by default, because each title spends a model call: `notre plugins enable thread-titles`.

## Use cases

1. **Scan parallel threads**: ten threads started from pasted errors read as "Fix the flaky checkout test", "Port the usage page" instead of ten stack-trace first lines.
2. **Keep your own name**: rename a thread before or while it answers; the generated title does not replace it.
3. **Bring your own titler**: a plugin replaces `threads.suggestTitle` with a local model or a rule.
