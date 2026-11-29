# Plugin requirements — what a plugin needs from the machine, and who installs it

> Written 2026-11-29 for work order Q20 (`plugins declare what they need: binaries, packages`) against `main@origin`
> `1917786c`. Owner ask, 2026-11-28 21:43: "can plugins provide deps? like binaries or pnpm deps or idk. are these
> downloaded on the fly? should they?"

Status: `DECIDED` — no silent download, ever; an unmet requirement refuses the enable with the install step, and only an
approved install (Q21) writes anything. The declaration shape and the check are `✓` (landed here); the wiring into the
manifest, the manager and `mao doctor` is `CANDIDATE` and is listed below as four chunks.

## The answer to "are these downloaded on the fly? should they?"

No, and no. A plugin declaring `ffmpeg` or `sharp` never causes a download:

1. **Check first.** The gate reads the file system only: a binary must exist in one of the directories of the `PATH`
   maocode starts with (or at an absolute path), a package must resolve from one of the plugin's roots. No spawn, no
   network, no `npm`/`pnpm` invocation, no cache.
2. **Refuse with the step.** Nothing present means the plugin is not enabled, and the refusal names each missing item with
   its `why` and the exact command that meets it. A user who does not want that install can leave the plugin off; that is
   a valid answer, not an error to work around.
3. **Install on approval only** (Q21). A download or an install is a separate, human-approved action with its own
   operation, its own lockfile entry and its own undo. Silent installs would make "enable a plugin" a supply-chain
   entry point, and a plugin could ship a payload for any transitive binary.

Cost of the strictness: a user with `ffmpeg` under a version manager maocode's `PATH` does not see gets a refusal that
names `ffmpeg` and the `PATH` maocode starts with — recoverable, and the fix is a sentence, not a JSON edit.

## Shape — `maocode.requires` in the plugin manifest

```json
{
  "maocode": {
    "requires": {
      "binaries": [{ "name": "ffmpeg", "version": ">=6", "why": "it encodes the clip" }],
      "packages": [{ "name": "sharp", "version": "^0.33", "why": "it resizes the thumbnails" }]
    }
  }
}
```

- `why` is **mandatory** (`Schema.NonEmptyString`): it is the only thing that tells a user whether they want the install
  at all, and it is what `mao doctor` prints beside the fix. A requirement without it is refused when the manifest is
  read, so a plugin author cannot ship a bare name and hope.
- `name` is a command on the `PATH` (or an absolute path, for a binary a plugin ships itself) or an npm package name.
- `version` is optional and is **shown** in the install step, not interpreted by the gate: the one version-range parser
  lives in `packages/runtime/src/version-range.ts` and the manager owns the comparison it needs, so a second parser here
  would be a copy of it. A range comparison for binaries (probe `<binary> --version`) would also spawn a process on
  every plugin listing — refused for that reason: an enable check must stay a file-system read.

## What landed (this order)

- `packages/plugin-host/src/requires.ts` (new): `RequiredBinary`, `RequiredPackage`, `PluginRequires`, `UnmetRequirement`,
  `unmetRequires` (file system only) and `refuseUnmetRequires` (`PluginRequiresUnmet`, with `missing`, `message` and a
  `hint` naming every fix). `packages/plugin-host` is where the shape belongs: both `@maocode/runtime` and
  `@maocode/plugin-manager` already depend on it, so no cycle is added.
- `packages/plugin-host/test/requires.test.ts` (new), 5 tests: an unmet binary refuses with the range and the `why`; a
  binary in a later search directory or at an absolute path is met; a package one root provides is met and one no root
  provides refuses; nothing declared needs nothing; and a declaration without `why` (or with an empty name) fails to
  decode.

## Red / green

- Red, on unchanged code: `pnpm exec vitest run packages/plugin-host/test/requires.test.ts` → fails, `Cannot find module
  '../src/requires.ts'`. No gate existed, so there was nothing to assert against: the red is the missing module, not an
  assertion. Said plainly because the order asked for an assertion failure.
- What the product does **today** with an unmet requirement: `requires.resources.binaries` (bare names, no `why`, no
  packages) is already refused at enable by `plugins/plugin-manager/src/manager.ts:288` (`resourcesMissing`) through
  `manager.ts:351` (`unmet`) and `manager.ts:371` (`requirementsRefusal`); a `packages` requirement has no shape at all,
  so a plugin that needs one cannot say so — that is the gap this order closes at the type level.
- Green: `pnpm exec vitest run packages/plugin-host/test/requires.test.ts` → 5 passed.

## What remains (not in this order's file list)

1. **Manifest** — `packages/runtime/src/manifest.ts` reuses `RequiredBinary`/`RequiredPackage` from
   `@maocode/plugin-host` inside `PluginManifest.requires`, and `requires.resources.binaries` (bare names, no reason)
   keeps working for the plugins that already declare it while a note in the plugin-author docs points at the new list:
   the two must not mean the same thing twice, so a manifest carrying both is refused rather than merged.
2. **Manager** — `resourcesMissing` calls `unmetRequires` with the `PATH` it already splits and the plugin's roots, and
   maps `UnmetRequirement` onto its `Requirement` (`kind: 'resource'`) so `PluginRequirementsMissing` keeps its one shape.
3. **Doctor** — `packages/runtime/src/doctor-*` lists unmet requirements per enabled plugin (the `plugins.list` summary
   already carries `missing`; doctor needs the row, not a second check).
4. **Export** — one line in `packages/plugin-host/src/index.ts`; kept out of this order because the file is not in its
   `Own` list, and the test imports `src/requires.ts` directly.
5. **Install on approval (Q21)** — the operation that meets a requirement, a human-only approval, a lock entry and an
   undo. Until it exists, the refusal's fix is the user's own `pnpm add` / installer command.

## Notes

- The old `r-plugin-deps` branch the order asked to check first does not exist: `git branch -a` and `git ls-remote
  --heads origin | grep plugin-deps` both come back empty in this worktree (2026-11-29).
- Prior art in the repository: `plans/work/manifest.md` (landed `requires.resources` and the host memory check) — this
  plan extends that shape with `why`, package requirements and one reusable gate; `VISION.md:31` already claims "the
  resources it needs (programs, environment variables, memory) … checked before it is installed, enabled or updated", and
  the packages half belongs to that line once chunk 1 lands. Status flips stay with the lead.
