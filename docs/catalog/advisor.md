---
readme: plugins/advisor/README.md
---

Ask a second model for a review or an opinion on the current step of a thread: it reads a bounded excerpt of the thread and answers in text. Off by default, because every answer spends tokens on a second model.

## Use cases

1. **A second opinion before shipping**: an agent that finished a risky change asks `advisor.ask` with a different model, and gets a short review of the step it just took.
2. **Break a tie between agents**: when two agents disagree, the thread's owner asks a third model to judge the excerpt and name what is wrong.
3. **Check a plan before spending a long run on it**: before a multi-hour migration, the agent asks the advisor (on `advisor.model`) whether its plan misses anything, and reads a short answer instead of finding out halfway.

## Key settings

1. `advisor.model`: the model the ask calls when the caller names none; without it `advisor.ask` fails with `AdvisorNotConfigured`.
2. `advisor.maxExcerptChars`: how much of the thread's newest messages the advisor reads, oldest-first, before the question.
