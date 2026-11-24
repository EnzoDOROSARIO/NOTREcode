# @maocode/docs

The documentation site, generated from the sources of truth: nothing in it is written twice.

```sh
pnpm run docs:build   # docs/reference/*.md from the registry, then the static site in docs/dist/ (open docs/dist/index.html)
pnpm run docs:check   # CI: fails when docs/reference/*.md is stale, with the command that fixes it
```

Both run offline: they spawn the checkout's own `mao` on a scratch installation (no project, no account, an empty
environment) and read files.

| Page                                       | Source of truth                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview, Principles                       | `README.md`, `PRINCIPLES.md`                                                                                                                                                                                           |
| Golden rules                               | the `## Golden rules` section of `AGENTS.md`                                                                                                                                                                           |
| Write a plugin                             | [guide/plugin-author.md](guide/plugin-author.md), with every code block included from [guide/hello-plugin/](guide/hello-plugin/) and its tests                                                                         |
| Operations                                 | `mao ops --json` (every contract), `tools.list { scope: 'all' }` (schemas, render specs, CLI naming, destructive / read-only), `tools.list` (what is exposed), `tools.exposed` (internal operations and their reasons) |
| Commands                                   | `mao guide commands --json`: the hand-written command table plus the commands generated from exposed operations                                                                                                        |
| Configuration                              | `mao config schema --json`: every plugin's settings with type, default, scopes, live or restart, environment variable                                                                                                  |
| Packages, Plugins, Apps                    | each `packages/*/README.md`, `plugins/*/README.md`, `apps/*/README.md`                                                                                                                                                 |
| `schemas/<id>.input.json` / `.output.json` | the JSON Schemas `tools.list` publishes (site only)                                                                                                                                                                    |

## Design decisions

1. **Own generator over an SSG framework.** The site is ~90 pages of markdown with tables and code; `marked` (one
   dependency, no transitive ones) renders it and ~150 lines add the layout, heading anchors and link rewriting. Astro
   Starlight would add hundreds of packages, a Vite build and a second toolchain for no feature we use; search and
   theming can come later as a plugin of this generator if needed.
2. **The registry comes from the real CLI**, not from importing plugins: the pages describe exactly what `mao` serves,
   generated commands and exposure included, and the generator needs no composition root of its own.
3. **Only registry pages are checked in** (`docs/reference/`), so a contract, exposure, command or setting change
   shows up in review and `docs:check` catches a forgotten rebuild. README, principle and guide pages render from their
   sources at build time and cannot be stale; `docs/dist/` is build output (ignored).
4. **The guide is executable.** `<!-- include: path -->` expands to the file itself, and
   `guide/hello-plugin/test/hello.test.ts` and `docs/test/hello-plugin.system.test.ts` run that plugin: conformance, behaviour, its render spec, install from its
   directory through the real runtime, configuration, a pack preview and an isolated child with its declared grant.
5. **Links keep working.** A link to a README the site renders goes to its page (anchors use GitHub's slugs); any other
   repository path links into the checkout (`../../<path>` from `docs/dist/`). Links to missing files are printed as
   warnings with the page that has them.
6. **Deterministic output:** sorted everywhere, the scratch home path scrubbed to `<home>`, so two builds on two machines
   write the same bytes.

## Tests

`pnpm exec vitest run docs`:

1. `reference.test.ts`: the pages from a fixed registry: generated commands marked, destructive and internal
   classification, input flags, setting defaults/scopes; pipes in descriptions escaped; site link rewriting and
   anchors; includes expand; golden rules extraction.
2. `guide/hello-plugin/test/hello.test.ts` (the example plugin's own test, included in the guide): it passes `assertConformance` (sources included), behaves as the guide says
   (destructive opt-in, error hint), its render spec prints `Hello Ada`, its manifest decodes.
3. `hello-plugin.system.test.ts`: `plugins.install` from its directory through `local()` runs it isolated, configure
   changes the greeting, `tools.list` carries its render spec and destructive flag, `packs.preview` lists it; and the
   `isolated-grants` conformance check passes with the empty grant.
4. `docs-current.system.test.ts`: `node docs/src/main.ts check` exits 0 on the checkout (the committed reference is
   current).
