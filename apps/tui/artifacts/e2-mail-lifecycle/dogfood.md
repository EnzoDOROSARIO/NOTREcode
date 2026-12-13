# E18 dogfood — delivery times on a TUI mail receipt

What this order asked: have notrecode's agent implement the lifecycle lines in the Mail screen's `entryText` — `queued`
from `createdAt`, `delivered` and `read` only when set, UTC with an explicit `Z` — while the first-line list and the
reply form stay as they are. The coding session was to run on an already approved model route; the receipt fixture on the
scripted model.

## The coding session: no approved route on this machine

The route was asked for before anything else (`coding-route.txt`):

```
$ node apps/cli/src/main.ts models recommend --json
{ "recommended": "offline/default", "choices": ["offline/default"], "fallback": true,
  "usable": false, "reason": "no model account is configured, so offline/default answers without a provider" }
```

A one-turn probe on a scratch home answers the same way, in words:

```
No model account is set up yet, so this is the offline fallback answering. Run `notre setup` to adopt a login or add an
API key, then `notre models recommend` to see what can answer, and ask again.
```

The signed-in CLIs on this machine (`claude`, `codex`, `opencode`) are not adopted into any notrecode home, and adopting
one — or an API key — is a change to an account, not something a work order authorizes. So the dogfood session ran on the
fleet executor (Mistral Vibe) rather than on a notrecode agent turn, and every other rule of the order held: own
participant identities only, no real mail, the receipt fixture on the scripted model, no change to mail semantics.

**Finding for the lead:** a dogfood order that needs a coding session needs the route to exist before dispatch, or it
needs the authorization to provision one (`notre setup` adopting a CLI login, or `notre plugins configure models` with an API
key). Otherwise the dogfood measures the executor, not the app.

## The prompt the agent got

> In `plugins/agent-mail/src/tui/mail.ts`, the Mail screen's `entryText` (what Enter shows for one message) names the
> state, the participants, the id, the message it answers and the body — but not _when_ the message passed each state,
> even though `agents.mail` already returns `createdAt`, `deliveredAt`, `readAt`. Add one line per state the message has
> reached: `queued <instant>` from `createdAt` always, `delivered <instant>` only when `deliveredAt` is set, and
> `read <instant>` only when `readAt` is set. Render each instant in UTC to the millisecond with an explicit `Z`, so two
> installations read the same moment. Keep the first-line list (`rows`) and the reply form exactly as they are: the list
> is one row per message and the form is `agents.send` with `replyTo`.

## Changes accepted, and rejected

Accepted:

1. One line per state, below `message <id>`, before the body — three separate lines rather than one `·`-joined line: at
   80 columns a joined line wraps mid-timestamp, and a wrapped instant cannot be read back by eye or copied.
2. `new Date(millis).toISOString()`, the repository's existing convention for a UTC instant (`apps/tui/src/app/screens/*`,
   `apps/cli/src/commands/*`). It ends in `Z` and keeps the millisecond.
3. A lifecycle that omits the stamps it does not have (`deliveredAt`/`readAt` null) instead of printing a zero — a zero
   renders as `1970-01-01T00:00:00.000Z` and reads as a real instant that never happened.
4. `answeredAt` is _not_ rendered: the state line already says `answered`, and the answer is named on the id line. Adding
   it would be a second source of truth for the same fact. (Left for the order that asks for the answered time.)

Rejected:

1. Rendering the stamps in the row `detail` as well — the list is one row per message and the detail is already full; the
   order keeps the first-line list unchanged.
2. A relative stamp ("2 minutes ago") — it dates the frame, so a snapshot could never be stable, and it hides the exact
   instant a person is comparing.
3. Local time with a zone suffix — the contract stamps epoch milliseconds, and two installations agreeing on an instant is
   the point.

## Red, then green

The failing fixture first, on unchanged code (`red.txt`):

```
$ pnpm exec vitest run apps/tui/test/mail-lifecycle.test.ts
AssertionError: the detail names when the message was accepted, in UTC:
  expected '┌─ threads 1 ──────────┐┌─ the parser…' to include 'queued 2026-11-30T07:24:59.586Z'
Tests 1 failed (1)
```

After the formatting change (`green.txt`):

```
$ pnpm exec vitest run apps/tui/test/mail-lifecycle.test.ts
✓ the times a mail passed through its life
  ✓ names queued and delivered in the detail, then read once a turn of its thread read it
Tests 1 passed (1)
```

The test reads the instants from the mail itself (`agents.mail`), so it asserts values, not a shape: the same message,
opened before and after a turn of its thread read it, names `queued <createdAt>`, `delivered <deliveredAt>` and then
`read <readAt>`, each matching `\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`, and no read line appears before that turn.

## The same message, before and after the recipient turn

`frames/entry-before-turn.txt` and `frames/entry-after-turn.txt` are one scripted run: message `775b8482…`, `queued
2026-11-30T07:24:52.590Z` and `delivered …52.593Z` in both, `read …52.758Z` only after the turn (`state` goes `delivered`
→ `read`).

## Obstruction outside Own: four stale mail snapshots

`apps/tui/test/screen-mail.test.ts` is red on unchanged `origin/main` (1ce0d2b2), before this order touched anything
(`screen-mail-at-head.txt`): its first snapshot, `flow-mail-80x24.txt`, predates the timeline and status-line drift
(`local ✓ done default · scripted/default pair <lease>` and the model notice row). The same drift affects
`flow-mail-read-80x24.txt`, `flow-mail-answer-form-80x24.txt` and `flow-mail-answered-80x24.txt`. Only
`flow-mail-entry-80x24.txt` is in this order's Own, so it is the only frame regenerated here — from a real run of the
screen, and it now carries the three lifecycle lines along with that drift. A `--update` sweep of the unit suite rewrote
fourteen `apps/tui/test/__screens__/*.txt` files, all of them unowned; they were reverted, not kept.

Result: the landing line's `mail-lifecycle.test.ts` is green, and `screen-mail.test.ts` stays red for a reason that
predates this order and lives in four files it may not touch. The cheap fix is one `--update` run of the mail screen by
whoever owns those frames.
