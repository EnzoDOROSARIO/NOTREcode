# composition

The CLI is meant to be a small composition host: it assembles plugins from a distribution manifest instead of importing
each plugin's package. This directory measures how far `apps/cli/src` is from that, and refuses the imports that make the
gap wider. The plan is `plans/work/composition-from-profiles.md` (§10.1 records what this directory
landed; the measured inventory is what `inventory.ts --markdown` prints).

## The inventory

    node tooling/composition/inventory.ts              # aligned tables
    node tooling/composition/inventory.ts --markdown    # the measured inventory as markdown
    node tooling/composition/inventory.ts --no-graph    # skip the bundle

It classifies every `@notrecode` specifier `apps/cli/src` and `packages/runtime/src` write (static, re-exported and
dynamic) into one of five kinds:

1. `type-only`: the clause binds nothing at runtime, so it loads nothing.
2. `contract`: a published contract surface — a `packages/*` library's API, or a plugin's `contracts`/`settings`/`schemas`/
   `config` subpath. The subpaths are `contractSubpaths` in `imports.ts`; `config` is the settings Schema a boot decodes,
   with the services and errors a composition root wires from it, so no plugin is constructed there.
3. `built-in registry`: a `/builtin` or `/builtins` subpath: registry entries, not an implementation.
4. `runtime`: a plugin's implementation — its root entry or any subpath that is not a contract.
5. `test-kit`: a package `apps/cli` declares in `devDependencies`.

For a plugin's runtime code it also splits the two shapes apart, because only one of them is a dependency at the module
level: a **static** import is an edge its importer always evaluates, a **dynamic** one is a row of a loader table and a
lazy chunk. Both scopes print their static edges, which is the list a distribution has to shrink.

It also classifies every direct dependency of `apps/cli/package.json` and `packages/runtime/package.json` from the
imports those packages write, `src/` read apart from the tests and build scripts (`dependencies.ts`): `runtime` (a value
import under `src/`, so a `dependency`), `built-in registry` (only a `/builtin` subpath), `type-only` (erased, so a
`devDependency`), `test kit` (nothing under `src/` names it) and `unused` (nothing names it). The table says what each
declaration is for; the removals it justified are in the version control log of the composition plan
(`jj file show -r 5b3f4da4 plans/work/composition.md`, "Dependency classification").

Then it bundles `apps/cli/src/main.ts` exactly as `apps/cli/build.ts` does (same externals, same module split) and reports
the entry chunk, what the entry imports statically, and the whole release. The classification says what the source
imports; the bundle says what the binary ships. They differ on purpose: a dynamic import is one row of a loader table and
one lazy chunk.

## The boundary

`test/boundary.test.ts` fails when `apps/cli/src` imports a plugin's runtime code that `allow.json` does not review, and
when `packages/runtime/src` grows a static plugin import outside `allow.json`'s `runtimeStatic` list — the edges a boot
pays for before any plugin loads. An
entry names the file, the specifier (`@notrecode/runtime-contracts/render`), and the reason it stays; omitting the specifier reviews every
specifier of that file, which is how the generated command loader table is covered. An entry matching nothing fails too,
so a moved import does not leave a stale decision behind.

It also fails when either manifest declares a direct dependency the package's own imports do not name (`unused`), and
when the section disagrees with the verdict: a package `src/` loads belongs in `dependencies`, one `src/` only erases, or
only the tests and build scripts name, belongs in `devDependencies`. That is what keeps a removed plugin package from
coming back as a direct dependency of the CLI.

`allow.json` also names the distribution (`packages/runtime/distribution.json`), and the test loads it.

## The distribution

A distribution is not a new format. It is two things, and the file keeps them separate:

1. `packages`: the plugin packages this build ships or makes installable, a minimal list of names. The inventory compares
   it with the bundle's own plugin packages, so the list cannot claim a set the binary does not contain or leave one out.
2. `profile`: the default profile, a `notrecode.profile` document — the format `notre --profile` reads and
   `packages/runtime/src/config.ts` defines. Its `plugins.builtin` record names the built-in set (a profile already
   treats that record's keys as the built-in ids it switches), each entry keeping its own default.

`packages/runtime/src/builtins.ts` declares the built-in entries and reads that profile: the record's order is the boot
order, and a manifest whose ids disagree with the declared entries throws at load instead of dropping a built-in silently.

`packages/runtime/src/plugin-loaders.gen.ts` is the other half, and it is generated too (`node
tooling/composition/loaders.ts`, registered in `tooling/regen`): one row per plugin package the core loads, so a built-in
entry names the package it needs — `loadPlugin('@notrecode/threads')` — instead of writing the specifier itself. The
manifest decides what may appear, `regen --check` keeps the table current, and `test/boundary.test.ts` fails on a source
that writes a package root by hand.

## The generators read the distribution

`distribution.ts` is the one reader: `readDistribution({ root, file? })` decodes the file (default
`packages/runtime/distribution.json`) into the plugin packages a build ships. Both table generators go through it, and
each takes it as an argument and returns text instead of writing its own file:

    renderPluginSurfaces({ root, distribution })   # apps/cli/src/*.gen.ts, apps/tui/src/app/screens.gen.ts
    renderPluginLoaders({ root, distribution })    # packages/runtime/src/plugin-loaders.gen.ts

A plugin package the distribution leaves out is not read at all: it has no command row, no flag syntax, no lazy loader
and no core loader. That is the difference the release distribution hides — every workspace plugin is in it, so
`regen --check` stays byte-identical — and a build with a smaller one shows.

Both mains take `--distribution <file>`, relative to the root, so a build is generated from the same tree with a
different plugin set:

    node tooling/plugin-surfaces/main.ts --distribution my-distribution.json
    node tooling/composition/loaders.ts . --distribution my-distribution.json

`tooling/regen` lists `packages/runtime/distribution.json` as an input of both generators, so changing what a build ships
reruns them instead of trusting a cached verdict.

The profile is also the defaults every boot starts from (`UserProfiles.overlay`): the distribution's settings first, the
installation over them, the selected user profile over both, then the project. An entry that sets no field states only
"shipped, default unchanged", so naming the built-in set this way adds no installation setting. `profiles.list` reports
it as `base`, apart from the profiles a person can switch to.

Run it on its own:

    pnpm exec vitest run --project unit --maxWorkers=2 tooling/composition/test/boundary.test.ts

The scan parses 121 CLI sources plus the workspace's plugin manifests, so the real-tree test sets its own budget.
