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
4. `--click`, `--select <css>` and `--role <role>:<name>` form one ordered list, run in flag order on **every** viewport.
   `--select '#open-settings'` clicks the one visible element that selector matches; `--role 'tab:Usage'` clicks the one
   visible element with that ARIA role and exact accessible name. Both search the topmost open dialog first, so a tab
   inside Settings is never confused with the rail tab behind it, and both refuse, naming the selector or role, when
   nothing or more than one visible element matches. Reach Settings › Usage on both viewports (a phone opens its Menu
   drawer first; the selector and role steps are the same list):

   ```sh
   $S shot --name settings-usage --phone-tap Menu --select '#open-settings' --role 'tab:Usage' \
     --expect "No model calls recorded per thread yet."
   ```

5. On a phone (390×844) the thread list is the `Threads` switcher item, not a sidebar: pass `--phone-tap Threads`.
6. Page-level actions through WebMCP need a person: they click **Pair WebMCP** in the tab and give you the pairing id,
   then `$S mao -- page tools --remote --pairing <id>` and `$S mao -- page call page.state --remote --pairing <id>`.
   There is no `--launch` and no unattended pairing; with nobody at the browser, drive the scratch page with `shot`
   (Playwright) instead. `mao guide page` has the whole flow.
7. `--json` on any command prints the result as one JSON line.
8. Never guess a command or a flag: `mao --help` prints the everyday commands and names the groups, `mao help <group>`
   (or `mao <group> --help`) one group, `mao --help --all` every hand-written and generated command, and
   `mao ops list --json` the operation registry the generated commands come from.

## 3. Drive a remote installation

`shot` and `smoke` also drive an already-running `mao serve` on another machine (over Tailscale, a VPS, a second Mac),
with the same desktop and phone captures. Nothing is started or torn down there.

```sh
S="node verification/src/scratch/main.ts"
export MAOCODE_SECRET_REMOTE=<a token from that server's server.tokens>
$S shot --url http://100.64.0.5:3080 --token secret:REMOTE --name remote --expect "my thread" --phone-tap Threads
$S smoke --url http://100.64.0.5:3080 --token secret:REMOTE   # runtime.info, a thread, both viewports, archived again
```

1. `--token secret:ALIAS` reads `$MAOCODE_SECRET_<ALIAS>`; a literal token is refused, and no command, error or JSON line
   ever prints the value. The token needs the remote `server.expose` to serve `threads.create`/`threads.get` (and the
   app's own reads; `@default` plus `@ui` covers a normal `mao serve`).
2. `--url` is what `mao serve` printed (it serves no page). The repo's web app is served locally on a loopback port and
   wired to that transport by the meta tags the page reads; a URL that already serves the app (a Vite or built page) is
   opened as is, and the tags are injected only when that page declares neither.
3. `--name`, `--at`, `--expect`, `--click`, `--select`, `--role`, `--phone-tap`, `--viewport` and
   `shot --feature`/`--update` keep their local meaning. `--update` still copies onto the feature's proof paths in
   **this** repository.
4. Evidence defaults to `verification/results/scratch/<time>/` and stays here (`--evidence <dir>` changes it).
5. `up`, `down`, `doctor`, `mao`, `map` and `processes` own the local instance and refuse `--url` with that hint.
   `up --remote` does not exist: start the server there yourself.

## 4. Find what is already proven

[references/feature-map.md](references/feature-map.md) lists every operation namespace: the package that defines it,
the commands that drive it, and its recorded evidence (CLI transcripts, desktop and phone screenshots, tests). Read the
row before verifying a feature; a row with only a test directory has no recorded UI or CLI proof yet.

## 5. Keep the map true

`map --check` compares the map with every operation a boot with all built-ins on serves (~50 s) and fails on an unmapped operation, a removed one, a duplicate,
a `TODO` cell, or a path that does not resolve. Added or renamed an operation? Run `node --run map -- --fix`: it writes
every row's operations cell from the registry, keeps one row per feature when a conflict left two, and stages a `TODO`
row for a namespace nobody mapped — then name that row's evidence (or write `none`) and its CLI by hand, and re-run the
check. A conflicted map is regenerated this way, never merged by hand. Never edit the check to pass.

## Gotchas

1. One instance at a time on a loaded machine; a cold Vite start can take a minute (`--ready-timeout-ms`, default 180000).
2. `up` returns while the instance keeps running (detached process group). Always end with `down`; `smoke` does it for
   you, also when a step fails.
3. The CLI shares the instance's SQLite home: a thread made with `mao` shows up in the web list.
4. Paths are canonical (`/private/var/…` on macOS); the transcript replaces them with `<scratch>`, ports with
   `<web-url>`/`<ws-url>`, ids with `<id>`.
