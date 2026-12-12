# Who makes `~/.codex/*.sqlite-{shm,wal}` directories

Owner's Mac, 2026-11-26 and again 2026-12-11: `~/.codex/state_5.sqlite-shm` and
`~/.codex/state_5.sqlite-wal` (and the `goals_1.sqlite` pair) exist as **empty
directories**, so `codex app-server` exits at initialize with
`unable to open database file (14)` / `failed to initialize sqlite state runtime`.
notrecode already names the repair (`packages/agent-runtime-contracts/src/codex-state-store.ts:11`,
wired into turns and the quota probe by `f45a739d43`), but not the cause.

Question: is a notrecode per-account codex-home mirror creating a directory for
every sidecar/entry name it links or copies? **No.** Nothing in this repository
mirrors a codex home, links sidecars into one, or creates a directory per entry
name.

## What notrecode does touch

1. **Reads `~/.codex` only.** Session discovery: `plugins/sessions/src/sources.ts:45`
   (`<home>/.codex/sessions`, `archived_sessions`), and an account's own home at
   `:58-61` (`<profileDir>/sessions`). Settings: `plugins/sessions/src/settings-plugin.ts:56-83`
   reads `<codexHome>/config.toml`. Skills: `plugins/skills/src/harness-skills.ts:59-73`
   lists `<codexHome>/skills` read-only. Detection: `plugins/ai-accounts/src/detect.ts:22`
   resolves the default `$CODEX_HOME`/`<home>/.codex`; `plugins/ai-accounts/src/drivers.ts:320`
   passes `CODEX_HOME: profileDir` to the CLI. None writes.
2. **Creates only the profile directory itself**, not its contents:
   `plugins/ai-accounts/src/accounts.ts:195-200` (`makePrivateDirectory`, a `makeDirectory` of
   the account's `profileDir`) and `plugins/ai-accounts/src/plugin.ts` wiring.
   `plugins/ai-accounts/src/import-dsh.ts` _adopts_ DSH's codex home (shared, private
   `shadowHomePath`, or DSH-managed) and never copies it — the refusals at
   `:496-503` say exactly that.
3. **Per-account private homes are created as one directory**, empty:
   `plugins/agent-runtimes/src/commandcode-runtime.ts:71-72` is the only per-account
   CLI-home creator and it is Command Code (`agent-runtimes/commandcode/<account>`),
   with no sidecar seeding.
4. **Skills links point the other way**: `plugins/skills/src/plugin.ts:232-233` symlinks a
   harness skill _into_ notrecode's own installed folder (`options.installed`), never
   into a codex home.
5. No `symlink`, `copyFile`, `rename` or `writeFile` in `plugins/agent-runtimes` or
   `plugins/ai-accounts` targets a codex home or a `*.sqlite*` path. The helpers that do
   create a parent directory (`plugins/ai-accounts/src/maintenance-store.ts:281`,
   `plugins/agent-runtimes/src/cli-ledger.ts:68`, `plugins/artifact-*`) are all under the
   notrecode `dataDir`/home.

## What is left as the likely author

Outside notrecode: any tool that "merges/mirrors" a CLI home by iterating entries of the
source and `mkdir -p`-ing each name at the destination — a generic home-sync, a
Dotfiles/Nix Home Manager activation, a DSH shadow-home writer
(`shadowRoot`/`shadowHomePath` in `plugins/ai-accounts/src/import-dsh.ts:16-68` is read-only
here), or `codex` itself racing a symlinked/checked-in `GIT_*` style directory. notrecode's
own DSH import deliberately does not do this.

## What would prove the author

1. `ls -ld ~/.codex/*.sqlite*` twice: if the directories reappear after `rmdir` while no
   notrecode process runs, the writer is another tool.
2. `fs_usage -w -f filesys | rg 'codex'` (or `sudo fs_usage`) during a notrecode boot with a
   codex account: proves whether notrecode writes there at all.
3. Search the fleet's home-sync/Nix activation for `${CODEX_HOME}` iteration.

Do not "fix" this in notrecode by adding a guard that repairs directories under a user's
CLI home: notrecode only owns `<home>/agent-runtimes/...` (golden rule 18).
