# tooling/knip: the unused-code gate

`node --run lint:unused` (run by `pnpm run lint`, after the warning ratchet and `lint:cycles`) runs [knip](https://knip.dev) 6 over the
whole workspace and fails when a workspace has more unused files, exports, types or external dependencies of one kind
than its cap in [caps.json](caps.json).

1. **Caps go down only.** A key is `<workspace directory> <issue kind>` (`packages/runtime exports`, `. catalog` for the root
   package). A key with no cap has cap 0, so a new workspace or a new kind starts clean. Over a cap, the gate prints every
   finding of that key as `file:line message` and the fix. After removing findings, `node tooling/knip/main.ts --write`
   lowers the caps to the current counts; it never raises one.
2. **The judge is the lint ratchet's.** [findings.ts](findings.ts) turns knip's JSON report into oxlint-shaped
   diagnostics and [gate.ts](gate.ts) hands them to `LintRatchet.judge`, `lowered` and `findingsOf`
   ([tooling/lint-ratchet/ratchet.ts](../lint-ratchet/ratchet.ts)), so both ratchets behave the same.
3. **Entry points are declared, not ignored.** [knip.jsonc](../../knip.jsonc) lists, per workspace glob, the files something
   launches by path: `bench/*.ts`, plugin `ui/*.js` modules registered as `{ _tag: 'Module', path }`, processes tests spawn
   (`test/fixtures/*`), opt-in `smoke.ts` checks, `apps/cli/build.ts`, the Alchemy deploy configs and the docs site. The only
   ignores are lint-rule fixtures (data fed to oxlint) and the per-operation types `pnpm run sdk:gen` emits.
4. **Workspace edges belong to `lint:cycles`.** knip skips `@maocode/*` dependencies: [tooling/workspace-cycles/unused.ts](../workspace-cycles/unused.ts)
   checks them and knows that a test package links its parent.
5. **A `declare module` augmentation target needs `@public`.** knip cannot see the augmentation as a use; the kernel's
   `ScopeLevelRegistry` and `ParticipantKindRegistry` carry the tag.

## Cost

knip caches in `node_modules/.cache/knip`. Measured on this machine (Apple Silicon laptop, 2026-11-25, 12 agents running,
load average 18–40), `node --run lint:unused`: 2.3–2.5 s CPU per run; wall 1.7–2.5 s at load 18 and 8–12 s at load 40;
3.5 s with a cold cache.

## Numbers (2026-11-25)

| Kind                | Zero-config knip 6.48 | Entry points declared | After the cleanup |
| ------------------- | --------------------: | --------------------: | ----------------: |
| Unused files        |                    79 |                     3 |                 2 |
| Unused exports      |                   188 |                   189 |                50 |
| Unused types        |                   316 |    153 (+162 sdk:gen) |                32 |
| Unused dependencies |               24 + 28 |                 8 + 3 |             8 + 3 |
| Duplicate exports   |                     1 |                     1 |                 0 |

Every remaining export and type sits in a directory another agent was editing at the time; the list is in
[plans/27-unused-code-gate.md](../../plans/27-unused-code-gate.md).

## Test

`pnpm exec vitest run tooling/knip` builds a one-package fixture repository, plants an unused export, and checks that the
gate fails with `packages/a/src/used.ts:2 unused exports planted`, that `--write` does not raise a cap, and that removing
the export passes again and drops the cap. Making the gate pass `--exclude exports` to knip fails that test.

[knip-kinds.test.ts](test/knip-kinds.test.ts) plants the three kinds dshfiles fails on that nothing exercised here: a
dependency a file imports without declaring it (`unlisted`), a script running a binary no package provides (`binaries`),
and an import resolving to nothing (`unresolved`). Each fixture writes its own `knip.jsonc` (entry `[]`, the `packages/*`
project glob) because knip skips a workspace whose `package.json` configures neither scripts nor dependencies and reports
nothing for a file nothing imports. Dropping a kind from `itemTypes` in [findings.ts](findings.ts) makes it pass, so the
test fails.
