# tooling/knip: the unused-code gate

`node --run lint:unused` (run by `pnpm run lint`, after the warning ratchet and `lint:cycles`) runs [knip](https://knip.dev) 6 over the
whole workspace and fails when a workspace has more unused files, exports, types or external dependencies of one kind
than its cap in [caps.json](caps.json).

1. **Caps go down only.** A key is `<workspace directory> <issue kind>` (`packages/runtime exports`, `. catalog` for the root
   package). A key with no cap has cap 0, so a new workspace or a new kind starts clean. Over a cap, the gate prints every
   finding of that key as `file:line message` and the fix. After removing findings, `node tooling/knip/main.ts --write`
   lowers the caps to the current counts; it never raises one.
2. **The judge is [caps.ts](caps.ts).** [findings.ts](findings.ts) turns knip's JSON report into oxlint-shaped
   diagnostics and [gate.ts](gate.ts) hands them to `KnipCaps.judge` and `lowered`, then names each finding over a cap
   with `OxlintReport.findingsOf` ([tooling/oxlint-report/report.ts](../oxlint-report/report.ts)).
3. **Entry points are declared, not ignored.** [knip.jsonc](../../knip.jsonc) lists, per workspace glob, the files something
   launches by path: `verification/bench/*.ts`, plugin `ui/*.js` modules registered as `{ _tag: 'Module', path }`, processes tests spawn
   (`test/fixtures/*`), opt-in `smoke.ts` checks, `apps/cli/build.ts`, the Alchemy deploy configs and the docs site. The only
   ignores are lint-rule fixtures (data fed to oxlint), the per-operation types `pnpm run sdk:gen` emits, and the
   declarations of the globbed entries under 6.
4. **Workspace edges belong to `lint:cycles`.** knip skips `@notrecode/*` dependencies: [tooling/workspace-cycles/unused.ts](../workspace-cycles/unused.ts)
   checks them and knows that a test package links its parent.
5. **A `declare module` augmentation target needs `@public`.** knip cannot see the augmentation as a use; the kernel's
   `ScopeLevelRegistry` and `ParticipantKindRegistry` carry the tag.
6. **Entry files' own exports are reported too.** `includeEntryExports` is on in [knip.jsonc](../../knip.jsonc), as dshfiles
   has it through its `include`, so an export only the entry file declares is a finding: 976 on main at wave 4, against 47
   under knip's default. It is a config setting, not a `--include-entry-exports` flag in `gate.ts`: knip's own config wins
   over the flag in the fixture repositories the tests write, and one switch the gate and its tests both read is one
   switch to get wrong. Two kinds of declaration stay, for their own reasons:
   1. **A path-launched entry's declarations are its API**, and `ignoreIssues` keeps them: a plugin `ui/*.js` module is
      loaded by name, a probe in `apps/web/test/fixtures` by URL from a page, `apps/web/src/web/ui/parts.ts` by the scene
      bundles. Nothing imports those files, so their declarations are data, like the lint fixtures.
   2. **A declaration is capped, never tagged `@public`.** A body declaration above its cap is a finding, and 67
      workspaces now record 887 of them: 729 in a plugin's `src/index.ts` re-exports, 138 in a plugin's `contracts`,
      `settings-contracts` and `ports` modules, and 20 in the `evals`, `docs`, `deploy` and `apps` entry scripts. On main
      at wave 4 only 138 of them had no importer inside `src` and only 5 were unreferenced even in their own file
      (`BlobStoreFailure`, `sniffMediaType`, `RenamePreviewOutput`, `remoteThreadPeerOperations`, `PortalsStore`), so the
      signal to act on is "a new one appears", which the caps give. The `@public` tag means "knip cannot see this use"
      (declaration merging, a name a test writes to a file), not "public API": tagging a re-export to silence the gate
      hides the one signal that asks whether anything should import it. Caps go down; the tag is not raised.

## Cost

knip caches in `node_modules/.cache/knip`. Measured on this machine (Apple Silicon laptop, 2026-11-25, 12 agents running,
load average 18–40), `node --run lint:unused`: 2.3–2.5 s CPU per run; wall 1.7–2.5 s at load 18 and 8–12 s at load 40;
3.5 s with a cold cache. With entry exports on (2026-11-27, same machine, more agents): 5.6 s CPU and 22.6 s wall cold,
about 8 s warm. One stronger machine would still fit; the next step for that is a fixture repository rather than the whole
workspace per case.

## Numbers (2026-11-25)

| Kind                | Zero-config knip 6.48 | Entry points declared | After the cleanup |
| ------------------- | --------------------: | --------------------: | ----------------: |
| Unused files        |                    79 |                     3 |                 2 |
| Unused exports      |                   188 |                   189 |                50 |
| Unused types        |                   316 |    153 (+162 sdk:gen) |                32 |
| Unused dependencies |               24 + 28 |                 8 + 3 |             8 + 3 |
| Duplicate exports   |                     1 |                     1 |                 0 |

The by-hand list of findings left in directories other agents were editing at the time needs no more work (2026-11-29):
the gate reports no unused file, the named declarations are gone or no longer reported, and `--write` leaves 0 slack. The
dependency findings left are held by caps (`deploy 3`, `agent-loop 2`, `agent-runtimes 1`, `apps/web 1`, `conformance
1`, `members 1`) with the two catalog entries `ws` and `@types/ws`.

## Entry exports (2026-11-27)

`knip.jsonc` sets `includeEntryExports`, as dshfiles does through its `include`. On main that reported 976 exports and
types no other file imports, against 47 under knip's default, and `caps.json` recorded 887 of them across 67 workspaces:
729 in a plugin's `src/index.ts` re-exports, 138 in its `contracts`, `settings-contracts` and `ports` modules, the rest in
the `evals`, `docs`, `deploy` and `apps` entry scripts. For a re-export the question is whether anything in NOTREcode
should import the name rather than reach it through the plugin's barrel: nothing does today, and knip's
string-reference heuristic (a literal naming an export) hides some of them from the report (measured on 153 of the 976).
A cap that rises means a new declaration nothing imports: delete it, or import it from where it belongs.

## Test

`pnpm exec vitest run tooling/knip` builds a one-package fixture repository, plants an unused export, and checks that the
gate fails with `packages/a/src/used.ts:2 unused exports planted`, that `--write` does not raise a cap, and that removing
the export passes again and drops the cap. Making the gate pass `--exclude exports` to knip fails that test.

The knip.test.ts fixture writes the `knip.jsonc` the repository uses for entry exports (`includeEntryExports: true`):
its one file imports its export, so only what the test plants is a finding.

[knip-kinds.test.ts](test/knip-kinds.test.ts) plants the three kinds dshfiles fails on that nothing exercised here: a
dependency a file imports without declaring it (`unlisted`), a script running a binary no package provides (`binaries`),
and an import resolving to nothing (`unresolved`). Each fixture writes its own `knip.jsonc` (entry `[]`, the `packages/*`
project glob) because knip skips a workspace whose `package.json` configures neither scripts nor dependencies and reports
nothing for a file nothing imports, and typeless strings an entry file exports are findings of their own under entry
exports. Dropping a kind from `itemTypes` in [findings.ts](findings.ts) makes it pass, so the test fails.
