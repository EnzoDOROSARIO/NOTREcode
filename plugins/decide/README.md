# @maocode/decide

The decision seam: one yes-or-no question against written criteria and the evidence for it, answered with a verdict and
a reason. A plan step's `Judge` condition asks through it instead of letting the agent that did the work grade itself;
any other judgement (a review gate, a rollout analysis) calls the same operation.

## The operation

`decide.ask` — `{ question, criteria, evidence?, model? }` → `{ verdict: 'pass' | 'fail', reason, decidedBy, model,
costMicros }`.

- `question`: what must be decided, in one question a yes or no answers.
- `criteria`: the conditions a pass requires, each concrete and checkable.
- `evidence`: what to judge — commands and their output, a diff, a receipt id.
- `model`: the model this call judges with; defaults to `plugins.builtin.decide.config.model`, else the cheapest model
  this installation can call.

Refusals: `DecideNotConfigured` when no model can answer, and `DecideRefused` when the judge answered nothing
(`empty`), prose instead of a JSON verdict (`unreadable`) or a verdict outside `pass`/`fail` (`unknown-verdict`). A
judge that rambles is never a pass.

## The default implementation, and replacing it

The default is `decide/judge-turn`: one model turn that reads only the question, the criteria and the evidence — no
thread, no workspace, no tools — so whoever did the work cannot talk it into agreeing. It answers
`{"verdict":"pass"}` or `{"verdict":"fail","reason":"…"}`.

`decide.ask` is a seam, not a command a person runs: its exposure is `Internal`, so no agent gets a judge tool to call
on its own behalf. A plugin replaces the implementation by contributing an `impl` that overrides the default name:

```ts
contribute(decideAsk).impl({ name: 'jev', overrides: ['decide/judge-turn'], run: askJev })
```

A classifier, a rules engine or a dedicated judge model is such an adapter (the `@dshfiles/jev` plugin in
`~/dev/dshfiles/plugins` is the reference). The operation, its callers and its refusals stay the same, and `decidedBy`
names whatever answered so a verdict is traceable.

## Settings

1. `decide.model`: the model the default judge uses when the call names none.
2. `decide.maxOutputTokens`: output tokens one verdict may spend (default 1 000).

## Status

Ships with the data and operations chunk of `plans/32-plans-as-steps.md`; its first caller is a plan step's `Judge`
condition, wired by the engine chunk.
