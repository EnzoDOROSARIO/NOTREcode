# Dogfood I28: one notice, one line — even when it is raised twice at once

**The operator's question.** "A line I have already been told says nothing new. Why did I get it twice?"

**The answer, measured.** Because the notice sink checked what it had printed, then read `notices.json`, and only then
wrote the id down — three steps with a disk read in the middle. Two raises of one id that meet inside that window both
pass both checks and both print. On the real CLI, in a scratch home, raising one id twice at once printed the line
**twice** before the fix and **once** after it, and the id was remembered on disk afterwards.

**Who ran it, where, with what.** The Q91 executor agent, worktree `gq91-28-dogfood-notice-once` on
`Darwin arm64 26.5.1`, Node `v24.21.0` (the tree pins `24.11.1`), `notre` from source (`node apps/cli/src/main.ts` at the
repository root). One scratch root, `/tmp/i28-dogfood`, holding a home and a project directory; never `~/.notrecode`, no
account, no credential, no provider call, no tokens. Removed after the run.

**Original symptom.** A person (or a plugin) who asks for the same notice twice, in one process, reads it twice. The
in-process memory and the on-disk memory are both consulted, and neither is claimed before the line is written.

## The reproduction, as a plugin reaches it

Notices are raised by plugins through `raiseNotice` (`packages/kernel/src/notices.ts:33`), so a scratch plugin is
enough and no part of the CLI has to be simulated. One file in the scratch home's `plugins/`:
`<home>/plugins/twice.plugin.ts` raises the same `{ id, line }` twice in one `setup`, concurrently
(`Effect.all([raiseNotice(notice), raiseNotice(notice)], { concurrency: 'unbounded' })`) and contributes nothing.

A notice is printed only where a person is reading a terminal, so every run below goes through a pty

```
$ cd <scratch>/project
$ NOTRECODE_HOME=<home> script -q /dev/null node <repo>/apps/cli/src/main.ts status
```

| Run                                   | `the same notice, raised twice at once`  |
| ------------------------------------- | ---------------------------------------- |
| pre-fix `apps/cli/src/notices.ts`     | 2 lines                                  |
| post-fix `apps/cli/src/notices.ts`    | 1 line                                   |
| a second `notre status`, same home    | 0 lines (`<home>/notices.json` holds it) |
| `--json`, `--quiet`, and stdout piped | 0 lines each                             |

The exact pre-fix transcript, with `<home>` and `^D\b\b` (what macOS `script` writes when it closes stdin) scrubbed:

```
$ NOTRECODE_HOME=<home> script -q /dev/null node apps/cli/src/main.ts status
the same notice, raised twice at once
the same notice, raised twice at once
! needs setup — run notre setup to pick a model
…
```

and after the fix, the same command and the same untouched home contents before it ran:

```
$ NOTRECODE_HOME=<home> script -q /dev/null node apps/cli/src/main.ts status
the same notice, raised twice at once
! needs setup — run notre setup to pick a model
…
$ cat <home>/notices.json
{
  "shown": {
    "dogfood:i28:double": "2026-12-01T00:52:50.210Z"
  }
}
```

**Why the CLI rarely shows it.** `plugins/triggers` already remembers the untrusted project in its own set _before_
raising (`plugins/triggers/src/plugin.ts:428-438`), so one generation of that plugin raises once however many times it
reconciles. The window the fix closes is the sink's, and what reaches it is any second raiser of the same id: another
generation of the same plugin after a hot reload, a second plugin that shares the id, or a plugin that raises the same
fact from two places at once as above.

## The fix, in one sentence

`noticeSink.raise` (`apps/cli/src/notices.ts:48-56`) now claims the id with a single `Ref.modify` before anything
suspends, and a raise that loses the claim returns; the json/quiet/piped guard stays first, then the `notices.json`
check, then the status line, then the write.

## Findings, ranked (outside this order's Own: reported, not patched)

| #   | Finding                                                                                                                                                                                                                                                                                                                        | Evidence                                                                                                              | Cheapest fix                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A notice cannot be observed without a pty: every scratch run above needed `script -q /dev/null` (which then writes `^D\b\b` into the capture), and a redirect to a file silently prints nothing. Someone testing a notice has no other knob.                                                                                   | the three 0-line runs above; `apps/cli/src/notices.ts:50` reads `sink.stdoutIsTerminal` from `Stdio`                  | Let `--verbose` keep the line on a non-terminal stderr, where the person asked to see diagnostics.                                            |
| 2   | `notre doctor` reports `! model  nothing answers but the offline demo` on a fresh home and the next step is two commands (`notre setup` **or** `notre accounts adopt`); a person who has neither account is left to guess which.                                                                                               | the `! needs setup — run notre setup to pick a model` line in the transcript                                          | Name the one step for a person with no account (`notre setup`), and let the notice say the demo works without one.                            |
| 3   | `apps/cli/test/notices.test.ts`'s third case fails on this machine for a toolchain reason, not a notice one: it asserts `notre doctor` succeeds, and doctor's `tools` check finds `pnpm 12.9.0` (the nix profile) ahead of the pinned `12.23.0` on the child's `PATH`. With the pinned release first the same file passes 3/3. | `✗ tools  pnpm 12.9.0 is below 12.23.0` inside the assertion message; then `3 passed` with `PATH=<pinned pnpm>:$PATH` | Machine setup, not code: put `12.23.0` first on `PATH` (the check's own hint says how). Reported so the next reader of this row is not stuck. |

## What this does not prove

The code change in this worktree was made by the fleet executor agent reading the source, **not by a notrecode agent
session**: no provider account was authorised for this order, and the only model that answers without one is the
offline demo, whose reply names how to connect an account. A scripted session (`NOTRECODE_SCRIPTED_MODEL`) would only
replay the commands written into its script, so it was not run rather than presented as autonomy. The double-raise
itself is real and reproduced on the real CLI; the "notrecode's own agent fixes it" half of the order stays open.

Nothing here says anything about two _processes_ raising one id: the claim is in-process, `notices.json` is written
best-effort, and no cross-process lock is claimed or added.

## Verified

- `pnpm exec vitest run apps/cli/test/notice-concurrent-raise.test.ts` → `3 passed` (red on the pre-fix file:
  `expected 'notice one\nnotice one\n' to equal 'notice one\n'`).
- `pnpm exec vitest run apps/cli/test/notices.test.ts` → `3 passed` with the pinned pnpm first on `PATH`; on a `PATH`
  whose first `pnpm` is 12.9.0 the third case fails inside `notre doctor`, before any notice is involved (finding 3).
- `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
  `node --run features:check` → clean.
