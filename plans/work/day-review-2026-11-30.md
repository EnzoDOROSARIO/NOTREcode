# Day review: main from 2026-11-30 09:50 to 14:10

Status: main-red fixes and the top security/behavior fixes are on branch `opus-day-review` (71 commits, one per root
cause). Resume here: dispatch batch R3 (`next-twenty-r3.md`, outside the repository, orders R1–R38); R17 commit 4 and
R18 wait for the owner (end of this file).

## Scope and method

Window: `git log origin/main --since='2026-11-30 09:50'` at `599f19c6b`, 469 commits from DeepSeek Flash and Codex
executors gated by focused tests only. Six slice auditors read every commit (stat for regen and screenshot churn), one
auditor checked tracker A1 (CLI assembled from plugins, orders W1–W24), one checked security orders T1–T10 and N1–N3 by
reverting each fix and running its test. The full unit, system, lint and typecheck gates ran once on the Linux box.

## Main was red, and nothing gated it

1. `node --run test:unit` on `599f19c6b`: 64 failed tests in 42 files. GitHub CI has no green run on `main` in its last
   300 runs: the `changes` job ends in about 2 s with no steps (runner or billing), so no unit or system job ran, and the
   lander runs focused gates only.
2. Root causes: commits that changed a default, an exposure group, a generator list or a rendered screen without the
   tests that pin them (stale tests, re-recorded with each changed line explained), and real bugs those tests caught:
   `web.extend` in both `@ui` and `@admin`; `threads.purge` in no group; an ended session asking for approval to
   extend; `inbox.readCommitted` unclassified; the composition classifier counting plugins as test kits, which hid
   three new CLI imports of `@maocode/mcp` and one of `@maocode/agent-loop`; a mistyped setting suggesting the first
   match; `mao inbox --help` losing its generated verbs; the weekly watchtower trigger disabling a trigger that does not
   exist on every boot; `codex-app-server` registered but run as a one-shot process with no prompt; a JSON object to
   paste in two hints; a bare URL breaking the docs build; `--detach` importing plugin contracts into the shared server.
3. After the branch: the unit failures left are environment — 12 need `jq` (absent on the Linux box), the rest pass
   alone and time out only under full-suite load (they change run to run: secret-vaults, styles, agent modes, the
   delegation stagger's wall-clock window).
4. The system suite on the branch: 49 files red under load. Rerun alone, 14 were fixed on the branch (among them a
   real bug: `mao chat new --workspace` on a fresh home reused a runtime booted without `autoWorkspace`), several are
   load or environment (`zsh`, git below 2.45), and the rest are orders R32–R38: the first-run card's `/catalog.json`
   404 on served pages, `mao doctor` failing a bundle-only install on a missing pnpm, plugin panels missing from the
   palette, four Settings tests that hang, 17 plugins failing conformance, `regen --check` missing a stale page.

## A1 is not closed

Half of W1–W24 is on main (W3, W4, W8, W13 partly, W10 partly, W14, W17, W18, W19). W1, W2, W5, W6, W7, W20, W21 and W22
are pushed and unlanded; W9, W11, W12, W15, W16, W23 and W24 were never pushed. `apps/cli` still depends on 41
plugins and `registry.ts` imports 38. The W24 proof does not exist, so "a different plugin set builds a different
CLI" is unproven. The ratchet `tooling/plugin-boundaries/cli-commands.ts` skips every file that imports `runtime.ts`,
so most one-plugin commands are invisible to it. Orders R1–R10.

## Security orders are closed; four holes remained

All 13 orders landed, and every test fails when its fix is reverted (13 mutation runs). Found beside them and fixed
on the branch, each failing-first: `compute.fork` (forks up to 16 billed machines) was served to `@tools`; an agent
acting for the owner could set an org's join policy to `open`, move projects or remove members; a paired device could
pair a device that outlives it, and a pairing request that failed to decode was read as `@default`. Left as orders:
`questions.answer` answerable by a device paired without `--approve` on an install with no org (owner decision, R17),
the TUI decisions guard reading a hand list instead of the registry (R17), `guest:chat` accepted by the web-app invite
pattern (R20).

## Other findings, by order

1. R11, R12: The land runs no unit project; agent `Co-Authored-By` trailers and `test:` commits carrying source land unchecked; `--no-cache` write-back is tested beside its parse site.
2. R13: TUI `/portals` is listed then refused on its own daemon (`place` not passed to `when`); Decisions and Traces keep state in module `let`s; a failed `agent.run` gives back a draft already posted.
3. R14: Runs panel recovery hints branch on an error-text prefix the wire no longer carries; the signed-out hint names AI accounts.
4. R15: Two browser tests were rewritten to accept panel state lost on tab switch and reload; `served-ui.system.test.ts` left red.
5. R16: `mao setup --web --page builder` still refuses from an installed `mao` although its commit says fixed; a failed docs build leaves a stale `dist`.
6. R19: Seven periodic checks are registered nowhere; `mao verify` never runs them.
7. R21: The network-sandbox refusal hint is built then dropped, and a duplicate probe stays.
8. R32–R38: the system-suite reds above.
9. R22–R31: Tests that cannot fail, duplicated rules in TUI screens, a timeline live row lost on a reused call id, `status --json` fields dropped, untested wiring, dead aliases.

## Needs the owner

1. Should `questions.answer` require `--approve` on a paired device (R17 commit 4)?
2. Delete `plugins/chat-bridge` (night review N39) or keep extending it (R18)?
3. GitHub CI: the `changes` job dies with no steps on every run; it needs a runner or billing fix outside the repository.
4. The Linux box needs `jq` for `tooling/ci-provider` tests (R30 makes the failure name it).
