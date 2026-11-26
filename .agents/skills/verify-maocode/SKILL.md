---
name: verify-maocode
description: Verify a maocode change on the real app through ONE scripted scratch instance — start web + kernel on a scratch MAOCODE_HOME and --port 0 with the scripted model (no tokens), drive it from the CLI and the browser, capture screenshots (desktop and phone) and CLI recordings, tear it down completely. Use instead of hand-building a dev environment, whenever a change needs proof on the running app (golden rule 9), when looking for existing evidence of a feature, or after adding or renaming an operation (the feature map must follow).
---

# Verify maocode

One command family, `node verification/src/scratch/main.ts` (from the repo root), owns the whole loop. Never start
`apps/web/src/dev.ts` by hand, never reuse `~/.maocode`, never kill by pattern.

**Cost: none.** The instance runs on the scripted model (`MAOCODE_SCRIPTED_MODEL`, replies `Scratch reply N: …`) in a
sealed environment: no provider key, no `~/.maocode`, `HOME` inside the scratch dir, so no signed-in CLI is adopted and
no token or subscription can be spent. A change that needs a real model is a periodic check
([verification/README.md](../../../verification/README.md)), not this skill.

## 1. Prove the harness works (first, and after touching it)

```sh
node verification/src/scratch/main.ts smoke     # ~90 s: up → doctor → 4 CLI calls → desktop + phone shots → down
node verification/src/scratch/main.ts map --check
```

`smoke` exits 0 only when every step and the teardown passed; the transcript is `<evidence>/smoke.txt`.

## 2. Drive one instance

```sh
S="node verification/src/scratch/main.ts"
$S up                                    # prints web URL, home, pid and `export MAOCODE_VERIFY_DIR=…`
export MAOCODE_VERIFY_DIR=<dir it printed>
$S doctor                                # read-only; each ✗ names its fix
$S mao -- threads new "my check"         # the real `mao` on the scratch home; recorded in <evidence>/cli.txt
$S mao -- -p "hello"                     # a whole agent turn, scripted
$S shot --name my-check --expect "my check" --phone-tap Threads   # <evidence>/my-check-{desktop,phone}.png
$S down --dry-run && $S down             # stops the process group, deletes the dir, proves 0 processes remain
```

1. `--evidence <dir>` on `up`/`smoke` picks where evidence goes (default `verification/results/scratch/<time>/`,
   gitignored). Committed evidence belongs next to the feature (`apps/web/artifacts`, `apps/cli/artifacts`): copy the
   files you keep there.
2. `up --turns <file>` replays your own scripted turns, a JSON array of `{"text": […]}` / `{"toolCalls": […]}` objects
   (the `MAOCODE_SCRIPTED_MODEL` shape), instead of the default `Scratch reply N` lines: a `toolCalls` turn makes the
   agent issue a real tool call, so the thread draws a real tool row for the screenshot. A missing or non-array file
   exits non-zero naming `--turns` before anything starts.
3. `shot` waits for the live connection and for `--expect` to be **visible** before shooting; on failure it saves
   `<name>-<viewport>-failed.png`: look at it first. `--click <text>` clicks that exact text first, which is how a
   screenshot opens a thread's timeline (click its sidebar row) rather than the new-thread page.
4. On a phone (390×844) the thread list is the `Threads` switcher item, not a sidebar: pass `--phone-tap Threads`.
5. For page-level actions use `$S mao -- page call page.state --launch <web-url>` (WebMCP, the agent's own path).
6. `--json` on any command prints the result as one JSON line.

## 3. Find what is already proven

[references/feature-map.md](references/feature-map.md) lists every operation namespace: the package that defines it,
the commands that drive it, and its recorded evidence (CLI transcripts, desktop and phone screenshots, tests). Read the
row before verifying a feature; a row with only a test directory has no recorded UI or CLI proof yet.

## 4. Keep the map true

`map --check` compares the map with every operation a boot with all built-ins on serves (~50 s) and fails on an unmapped operation, a removed one, a duplicate,
or a path that does not resolve. Added or renamed an operation? Edit its row (or add one), name its evidence or write
`none`, re-run the check. Never edit the check to pass.

## Gotchas

1. One instance at a time on a loaded machine; a cold Vite start can take a minute (`--ready-timeout-ms`, default 180000).
2. `up` returns while the instance keeps running (detached process group). Always end with `down`; `smoke` does it for
   you, also when a step fails.
3. The CLI shares the instance's SQLite home: a thread made with `mao` shows up in the web list.
4. Paths are canonical (`/private/var/…` on macOS); the transcript replaces them with `<scratch>`, ports with
   `<web-url>`/`<ws-url>`, ids with `<id>`.
