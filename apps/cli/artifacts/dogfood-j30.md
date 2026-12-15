# Dogfood J30 — applying a preset deliberately, never from a stale preview

- Run id: `j30-dogfood-preset-2026-11-30` (one session, kept for this record only)
- Claim under test: VISION 1.26 — a preset shows every plugin it names with the exact change for each, and applying
  refuses with nothing written, naming the fresh plan, when the state moved since that preview.
- Surface/host: `notre` on Linux, Node 24.22.3, this worktree (`gj30-30-dogfood-preset` off `main@1ce0d2b2d497`), one
  scratch `NOTRECODE_HOME` per sequence, `NOTRECODE_SHARED_SERVER=off`, warm pnpm store, no model turn and no network: every
  plugin named is a built-in, so nothing was downloaded and no account or owner profile was touched.
- Evidence: [`preset-stale-dogfood.txt`](preset-stale-dogfood.txt), regenerated and compared line for line by
  [`../test/preset-stale-dogfood.system.test.ts`](../test/preset-stale-dogfood.system.test.ts).

## The original symptom, and what held

A person declares one recipe of their own (`<home>/presets.json`: `quiet-desk`, agent loop on, web tools off), previews
it, changes one plugin the preset names on their own (`plugins configure web-tools '{"fetch":{"maxBytes":2097152}}'`),
then applies the preview they still hold.

Held, end to end:

1. `notre presets preview --name quiet-desk` listed both plugins it names, the unchanged `agent-loop` included, and the one
   change it would make (`web-tools` → disabled).
2. The stale apply was refused — `error: quiet-desk changed since the preview`, `hint: Nothing was written…` — and
   nothing was written: `web-tools` stayed `enabled`, its config stayed the value the person set, and no
   `packs/installed/quiet-desk.json` record appeared.
3. The fresh plan applied exactly the change it previewed (`web-tools` → `disabled`), the token it returned differed from
   the stale one, the edit made since survived (the preset carries no removal), and the installation record was written
   so `packs remove quiet-desk` can undo it.

Red proof: substituting the fresh plan for the stale one (a re-preview before the apply) fails the refusal assertion at
`apps/cli/test/preset-stale-dogfood.system.test.ts:103`, so the assertion is load-bearing, not a description of output.

## Findings, ranked

### 1. The refusal names a next step that cannot produce the token it asks for (product, plays into a dead end)

`presets apply` refuses with

```text
error: quiet-desk changed since the preview
hint: Nothing was written. Preview it again and apply the token that plan returned: `notre presets catalog` then `notre presets preview <name>`; another caller previews with presets.installPreview.
```

`notre presets preview --name <name>` answers a `PresetPlan` that has no `token` field (`notre ops describe presets.preview`
shows the output schema), and the description of the operation repeats the promise: "`token` is the one previews.apply and
previews.install take". Only `notre presets install-preview --name <name>` returns one. A person following the hint
literally hunts a token the command never prints; what works is the second half of the hint (`presets.installPreview`) or
an apply with no `--token`, which writes whatever the state is by then — the opposite of applying deliberately.

Cheapest fix (outside this order's `Own`): either add `token` to `PresetPlan`/`presets.preview` (it is already computed
in `preset-engine.ts`'s `planAndState`) so the sentence becomes true, or word the hint as the two followable commands
(`notre presets install-preview <name>` then `notre presets apply <name> --token <token> --yes`). Owner:
`plugins/plugin-manager/src/preset-engine.ts` + `plugins/plugin-manager/src/contracts.ts`.

### 2. `notre presets --help` does not exist, and the refusal for a positional points at it

```text
$ notre presets --help
error: unknown command "presets"
hint: To send it as a prompt: notre -- presets (or quote it: notre "presets")… a plugin's own commands appear once its plugin is installed and enabled (notre plugins list).

$ notre presets preview daily
error: Unexpected positional argument: "daily"
hint: Run `notre presets preview --help` for its arguments and flags; `notre guide commands` lists every command.

$ notre presets preview --help
error: unknown command "presets"
```

The `presets` name is claimed by the agent-presets plugin's hand-written group (`notre presets list` answers the two agent
presets, `planner` and `reviewer`), while the plugin manager's `presets.*` operations are generated under the same name
and do dispatch (`notre presets preview --name quiet-desk` works). Neither help route reaches the generated verbs, so their
flags are discoverable only through `notre --help --all`, and the "did you mean" hint from the positional refusal is itself
a dead end, which PRINCIPLES' guided-surface rule forbids. Two features sharing one group name is the cause; a name
(`notre preset-recipes`, `notre setup-presets`, or folding the recipe verbs under `notre packs`) is the cheapest fix.

### 3. `presets.*` still prints JSON where the ledger wants a report (known, tracked)

`presets preview`, `presets catalog` and `presets apply` print their operation JSON rather than the one-row-per-item
screen `apps/cli/test/cli-output-policy-fixtures.ts` describes for each of them. That is already the `pendingReports`
ledger's entry (same file, `presets.*` rows), not a new gap; the recording here shows the JSON a person actually sees
today, and `plugins info` — a hand-written screen — is the readable half of the same session.

## Limits of this run

- One installation-scope recipe of the person's own; no project-layer `.notrecode/presets.json`, no built-in recipe beyond
  `presets catalog`'s listing, no pack download, no `everything`-style recipe, no owner profile, nothing outside a
  scratch `NOTRECODE_HOME`.
- The CLI is driven in-process (`runCliIn`) rather than through a spawned `notre`; a PTY session and the web preset picker
  were not exercised, and no model turn ran.
- In the recording the tokens and the scratch paths are placeholders (`<token>`, `<scratch>`); the generation counter and
  every word are the binary's own output.
