# @maocode/assist

The host's side of a help session: a person on this machine lets someone else (and that person's agent) act on it, for a
while, inside a scope, with every call on the host's terminal and a stop key that revokes them.

The other pieces live elsewhere on purpose: pairing a device is `@maocode/relay` (`devices.*`, `relay.serve`, and the
`link`/`code` pairing methods of `@maocode/pairing`), the helper's own command is `mao join` in the CLI, and the
no-install one-liner is lane A3 of the help-link plan. This plugin is the **host's guard**: what a scope exposes, what the
host is asked, and what the host's log keeps.

## What `mao get-help` does with it

1. **Consent, before anything dials.** The scope as verbs, the lifetime, the approval mode and the audit path are printed
   first; a piped run without `--yes` starts nothing, so EOF is never mistaken for agreement.
2. **A scoped, expiring device, with the method you chose.** `--method link` (default) mints a one-time link with
   `devices.pair { expose: AssistScopes.operations(scope), deviceTtlSeconds: minutes, confirm: true }`; `--method code`
   mints a `pairing.offer { method: 'code' }` door and the helper runs `mao join <code>`. Either way the helper only ever
   reaches the operations the scope lists, the device expires by itself, and nothing it calls runs before the host has
   compared the match code — with `code`, the owner's `pairing.decide` creates the device, so an unapproved code has
   nothing to admit.
3. **The match code.** The host prints the code both screens show and answers y/N. With `link`, `y` runs `devices.confirm`
   and `n` revokes the device; with `code`, `y` runs `pairing.decide { allow: true }` and `n` refuses the request, after
   which no device exists to revoke. Either way the session never opens on `n`.
4. **The live log.** Every call from that device becomes one terminal line (≤160 characters) and one JSONL record in
   `mao-get-help-<timestamp>.log`: `{at, caller, operation, verdict, detail}`. Verdicts are `read`, `approved`, `trusted`,
   `refused`, `unanswered`, `denied`.
5. **Per-command approval.** Reads (queries and subscriptions) run at once. Every mutation waits for `y` / `a` (always
   this session) / `n`, and 120 s without an answer refuses it.
6. **Stop.** `q` then Enter, or Ctrl-C: the device is revoked, the session ends, and the next call from the helper is
   refused. The audit file stays; nothing else does.

## Scopes

| Scope   | What the helper may reach                                                                                | The consent screen says                                                             |
| ------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `read`  | `fs.read`, `fs.glob`, `fs.grep`, `shell.output`, `workspace.root`, `processes.list`                      | reads files, searches them, reads shell output and lists processes; changes nothing |
| `files` | `read` plus `fs.write`, `fs.edit`, `fs.applyPatch`                                                       | reads files and creates, edits, moves or deletes files under the workspace root     |
| `shell` | `files` plus `shell.run`, `shell.kill`, `processes.logs/follow`, `processes.start/stop/restart/shutdown` | …your whole user account, not just this project                                     |

Reads are classified by the operation's own kind (`query`/`subscription`), not by an id list, so a new query in a family
is a read without touching this plugin. The guard is contributed only for the operations a scope can expose, never for
the whole registry. Process logs print environment dumps and tokens, so only `shell` grants them, and the consent screen lists every
operation the chosen scope grants.

## What it is not

- **No operation.** There is nothing to expose: `mao get-help` owns the lifecycle, and the helper's agent calls the host's
  ordinary operations through the relay transport.
- **No store, no service.** The session is a value (`makeAssistSession`) that `mao get-help` creates and drives; tests drive
  the same value without a relay or a terminal.
- **No permissions change.** The guard only acts on the `did:key` the host admitted; the local person, their agents and
  other installations pass through untouched. `--trust-session` answers `a` up front and still logs every call.

## Test

```
pnpm exec vitest run plugins/assist
pnpm exec vitest run apps/cli/test/get-help.system.test.ts
```

`plugins/assist/test/session.test.ts` is the proof of the four rules, against a real tools-core kernel and workspace:
consent refused runs nothing; a read runs, is logged and never asks; a write parks until the host answers, and `n` leaves
no file behind; `a` stops asking; a different caller (the host's own agent) is neither asked nor logged; an ended session
refuses everything; an unanswered change times out. `scopes.test.ts` proves the scopes nest and stay off the registry;
`audit.test.ts` proves the 160-character line, the JSONL record and the append.

`apps/cli/test/get-help.system.test.ts` drives the command itself against a loopback relay and a real paired device: the
printed link, the match code both screens show, a read logged without asking, a write parked until the host answers, `q`
revoking the device with the next connection refused. It also pins that a closed terminal (EOF) admits nothing before the
code is compared and stops a live session like `q`, and drives `--method code` end to end with a second installation
running `mao join`: no device while the request waits, one code on both screens, and one confirmed device after the
approval. The recorded sample is `apps/cli/artifacts/get-help.txt`.
