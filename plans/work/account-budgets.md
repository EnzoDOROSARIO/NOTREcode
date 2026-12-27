---
work: plan
id: acbdgt27
workstream: rcjhw814
short: Budgets
audience: user
---

# Account budgets: combinable rules on subscription windows

Owner round 18 item 8 (2026-12-04): an AI account card shows the rules that hold its subscription windows, with a link
to configure them, and the rules combine: "20 % of the weekly window for the next 2 h (or 2 days)", "100 % of the next
two 5-hour windows", "use everything while at least 10 % of the weekly and the 5-hour windows remain, until Monday, then
100 %", one or several at once.

## What `plugins/budgets` supports today (read 2026-12-04)

A budget is one rule: `scope` (installation, project, thread, agent, participant, trigger, run) × `metric` (`costMicros`,
`tokens`, `calls`, `wallMillis`, `quotaPercent`) × `window` (`run`, `day`, `week`, `month` in UTC, `rolling` N minutes,
`total`) × `limit`, with `alertPercent`, `pausePercent` and `onExceed` (`deny` or `ask`). `quotaPercent` names an
ai-accounts `account` and a `quotaWindow` (an id such as `five_hour`, or a kind: `session`, `weekly`); its spend is the
provider's own used percent of that window, so `limit: 90` keeps a 10 % floor. Every enabled rule applies at once, so
rules already combine as a conjunction: a call passes only when every rule in scope passes.

Missing: a rule cannot start or stop on a date, cannot count spend since a moment (only the provider's absolute used
percent), and cannot count windows.

## Rule shapes and how each maps

| Shape                                             | Example                                         | Needs                                                                                  | Status                  |
| ------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------- |
| Floor: keep X % of a window                       | keep 10 % of weekly and of 5 h                  | `quotaPercent`, `limit: 100 − X`, one rule per window                                  | ✓ today                 |
| Dated floor: keep X % until a date, then all      | keep 10 % until Monday 09:00, then 100 %        | `from` / `until` on any rule                                                           | ✓ 2026-12-04 (smallest) |
| Share over a period: Y % of a window for a period | 20 % of weekly over the next 2 h or 2 days      | `quotaShare`: spend = used % now − used % at `from`, across resets; a stored baseline | ✓ 2026-12-05            |
| Next N windows                                    | 100 % of the next two 5 h windows, then stop    | `windows: N`: the rule ends when the Nth reset after `from` passes (`until` computed) | ✓ 2026-12-05            |
| Several combined                                  | dated floor + share, on two accounts            | several rules; every active one holds (existing conjunction)                           | ✓ today                 |

## Engine design (DECIDED, owner may revise)

1. **Activation period** (built): `from` and `until` (epoch ms, `until` exclusive) on every budget. The engine's
   `active` set keeps a rule only inside its period, so a dated rule costs one comparison per call and a schedule is a
   list of dated rules. `budgets.status` lists only the rules in their period; `budgets.list` lists every definition.
2. **Share over a period** (`metric: quotaShare`): at `from` (or the first check after it) the engine stores the
   window's used percent and its `resetsAt` as a baseline row in the budgets store. Spend is `used − baseline` while
   `resetsAt` is unchanged; after a reset the spend so far is carried and the new window counts from 0. `limit` is the
   share in percent. A missing reading keeps the last spend (never resets it to 0), and a rule whose account never
   reported is `unknown`, which the card says.
3. **Next N windows** (`windows: N` on a `quotaPercent` or `quotaShare` rule): the rule records the window's
   `resetsAt` at `from`; each later reset counts one, and the rule's `until` becomes the Nth reset. Nothing else in the
   engine changes: the activation period from point 1 does the rest.
4. **Presentation**: each rule reads as one sentence on the account card ("Keeps 10 % of Weekly until Mon 09:00",
   "20 % of Weekly until 23:00 · 6 % used"), the card links to Settings › Budgets, and `notre budgets set` takes
   `--from` / `--until` (built) and later `--share` / `--windows`.

## Progress

| Step                                                       | State                           |
| ---------------------------------------------------------- | ------------------------------- |
| Account maximum per window (jjz313hd, jdzfqgyz) | AI accounts owns the maximum. PlanGuard checks provider usage before routing and during a turn. Only a person can approve changes. |
| Account card (plan badge, bars, resets, menu, budget line) | landed in this round            |
| `from` / `until` on budgets, CLI flags, test               | landed in this round            |
| `quotaShare` baseline                                      | landed 2026-12-05               |
| `windows: N`                                               | landed 2026-12-05               |
| Card and panel sentences for both                          | landed 2026-12-05               |
| Announced Codex resets (mthwteqa) | Landed, not seen on the server yet. Optional tracker and per-account owner switch. A regular announcement pauses the maximum for 12 hours by default. Withdrawal, expiry or two missed reads restore it. Forecasts and banked credits never qualify. |
| Saved Codex resets (c3dydpdh, kyhb3kk1, xhz3cm86) | Built, not landed. One switch per account, off by default, only a person changes it. On: a saved reset is used when the week is used up (100 %, or the account's lower maximum) unless a free reset is announced or the week refills within 12 hours, and in any case 5, 10 or 15 minutes before it expires. A person's own press is only warned about these waits, not refused. Codex is started when stored data gives a reason and every 30 minutes, not every minute. Below the limit nothing is used. One notice after each use. The rule is one function, `plugins/codex-resets/src/rule.ts`. |
| Settings › Budgets editor for the four shapes              | next; open question             |

Owner asks this plan covers (built, not live yet; ticked once they run on the server):

- [ ] An account can have its own weekly maximum, such as 40 %, on any provider; left: see it hold on the server ^jjz313hd
- [ ] That maximum is set on the account's page in AI accounts; left: set one there on the server ^jdzfqgyz
- [ ] NOTREcode knows of announced Codex resets from codex-resets.com, so an account is used up before one instead of wasted; left: switch it on and see one announced reset ^mthwteqa
- [ ] A saved Codex reset is not used while enough of the week is left, only shortly before it expires; left: land it and see one real use ^c3dydpdh
- [ ] An account with a lower weekly maximum uses a saved reset at that maximum by itself, without a button; left: land it and see one real use ^kyhb3kk1
- [ ] The card has one simple view: a reset is used 5 minutes before it expires or when the week is used up; left: land it and see one real use ^xhz3cm86
- [ ] An agent can ask for a saved reset; left: land it ^5th89bg3
- [ ] A saved reset can be used while the person sleeps, without wasting one; left: land it and see one real use ^eah1c3m9
- [ ] A simpler card that also uses a reset 5 minutes before it expires; left: land it ^636zytbv
- [ ] The same on a phone; left: land it ^dk7ajyz8
- [ ] Where Revoke stands on a computer: the approval form it was about is gone, the one switch replaces it; left: land it ^sn4t8dhn
- [ ] Where Revoke stands on a phone: the approval form it was about is gone, the one switch replaces it; left: land it ^7jgftnj0
- [ ] The wording and width of the approval form on a computer: the approval form it was about is gone, the one switch replaces it; left: land it ^agwgvbq6
- [ ] The wording and width of the approval form on a phone: the approval form it was about is gone, the one switch replaces it; left: land it ^mh5nm7d6

Resume here: the Settings › Budgets editor for the four shapes (the card and panel Budgets buttons open
Settings › Budgets today); "then stop" after N windows needs a follow-up rule whose `from` is the computed `until`.
