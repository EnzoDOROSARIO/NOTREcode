# @maocode/docs

The documentation site, generated from the sources of truth: nothing in it is written twice. Astro Starlight renders
it ([plans/19-docs-site.md](../plans/19-docs-site.md)); `docs/src` is the data layer that feeds it.

## How to view the docs

1. `pnpm run docs:serve` serves `docs/site/dist/` on `http://127.0.0.1:4173/`, prints that URL and opens it in a
   browser tab when started from a terminal (`MAOCODE_OPEN=0` never opens one, `MAOCODE_OPEN=1` always does,
   `BROWSER=<command>` picks the opener, `BROWSER=none` skips it; never under CI or from a pipe). `--port 0` picks a
   free port, `--host` binds elsewhere; Ctrl+C stops it. It builds the site first when `docs/site/dist/` is missing.
2. `node --run regen` rewrites every generated file from its source (`docs/reference/*.md`, the SDK's
   `operations.ts`, `pnpm-lock.yaml`); `node --run regen -- --only docs/reference` is the fast half, without the Astro
   build. A generated file holding conflict markers is regenerated, never merged.
3. `pnpm run docs:build` refreshes `docs/reference/` from the registry, writes the Starlight content tree and runs
   `astro build` into `docs/site/dist/` (about 25 s here: ten `mao` boots in parallel, then 9 s of Astro for 137 pages
   and the Pagefind index).
4. `pnpm run docs:check` is the CI gate, without building: CI generates `docs/reference/` first
   (`node docs/src/main.ts reference`), then `regen --check` runs every generated file's own check, so it fails when a
   committed generated file is stale (the SDK's `operations.ts`, `pnpm-lock.yaml`, the surface tables), and it fails when
   a built-in plugin has no `docs/catalog/<id>.md` (or one names no built-in, an unknown key setting or a missing file),
   or when a page links to a repository file that does not exist; each failure says what to fix. The reference pages are
   gitignored, so a hand edit to one is rewritten by the next build instead of being diffed.
5. `pnpm --filter @maocode/docs run dev` runs `astro dev` over the last generated content for live CSS and component
   work.

Build and check run offline: they spawn the checkout's own `mao` on scratch installations (no project, no account, an
empty environment) and read files.

| Page                                 | Source of truth                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview                             | `README.md`                                                                                                                                                                                                                                                                                                                                                                          |
| Quick start, Concepts                | [start/quick-start.md](start/quick-start.md), [start/concepts.md](start/concepts.md): hand-written, one command per step or concept; every `<!-- doc-run -->` block is executed by [test/quick-start.system.test.ts](test/quick-start.system.test.ts) on a scratch home with nothing configured and no account                                                                       |
| Principles                           | `PRINCIPLES.md`                                                                                                                                                                                                                                                                                                                                                                      |
| Golden rules                         | the `## Golden rules` section of `AGENTS.md`                                                                                                                                                                                                                                                                                                                                         |
| What you can do                      | [guide/what-you-can-do.md](guide/what-you-can-do.md): one task per section, its command, and where the details live                                                                                                                                                                                                                                                                  |
| Write a plugin                       | [guide/plugin-author.md](guide/plugin-author.md), with every code block included from [guide/hello-plugin/](guide/hello-plugin/) and its tests                                                                                                                                                                                                                                       |
| Operations                           | `mao ops --json` (the static contract table) merged with `operations.contracts` and `tools.list { scope: 'all' }` on a boot with every built-in on (contracts, streams and subscriptions included, of plugins only a boot loads), plus `tools.exposed` (classification and the internal reasons) and `tools.list` (what is exposed).                                                 |
| Commands                             | `mao guide commands --json`: the hand-written command table plus the commands generated from exposed operations                                                                                                                                                                                                                                                                      |
| Configuration                        | `mao config schema --json`: every plugin's settings with type, default, scopes, live or restart, environment variable                                                                                                                                                                                                                                                                |
| Plugin catalog (`/catalog/<id>/`)    | `catalog.json`, built by `pnpm run docs:build` into `docs/site/src/generated/` and never versioned (a default boot and a boot with every built-in on: switch default, operations, commands, settings, grants; `profiles.list` for the built-in profiles) + [catalog/&lt;id&gt;.md](catalog/README.md) (pitch, use cases, key settings, which screenshots and CLI recordings to show) |
| Build your profile (`/builder/`)     | the same catalog data plus each entry's pitch and key-setting explanations; [src/builder-view.ts](src/builder-view.ts) over [src/profile-builder.ts](src/profile-builder.ts), in the browser                                                                                                                                                                                         |
| Package, Plugin, App READMEs         | each `packages/*/README.md`, `plugins/*/README.md`, `apps/*/README.md`                                                                                                                                                                                                                                                                                                               |
| `/reference/schemas/<id>.input.json` | the JSON Schemas `tools.list` publishes (site only)                                                                                                                                                                                                                                                                                                                                  |

## Setting maocode up from outside it

1. **The plugin catalog** has one page per built-in: what it is for, on or off by default (and the command that flips
   it), real use cases, the screenshots its browser tests take and its recorded CLI sessions as terminal blocks, then
   its operations (each is an agent tool, an MCP tool, a `mao` command and a palette action) and its settings.
2. **Build your profile** (`/builder/`) runs in the browser: start from the defaults, a built-in profile (`full`) or
   everything on; toggle plugins; set their key settings (explained, validated against their schema); see the diff
   against the defaults; copy a `mao config import 'mao1.…'` string, a `mao profiles import 'maoprofile1.…'` string, the
   `.maocode/profiles/<name>.json` file or plain `mao config set` lines. The choice lives in the URL fragment, so a setup
   is a link.
3. **`mao setup --web`** serves the same page on `127.0.0.1` with a one-time bootstrap token and adds an apply flow:
   Check (the installation answers; start from what it already sets) → Preset → Review (the server previews the result
   against the current config through `config.import` or `profiles.import`) → Apply → Done. Apply refuses a plan when
   the config changed since its review, and a plan applies once. A checkout that built the setup app (`apps/setup/dist`)
   serves that page instead, and `--page builder|app` says which page to serve: naming one is a promise, refused with its
   build command when it is missing, and only the default prefers the setup app. The fragment's token is traded once for
   an `HttpOnly` session cookie plus a CSRF token; the API checks the Host (loopback only), the Origin, the session and
   the CSRF token, and answers 401 with no session where it answers 403 for a session used wrongly; see
   [apps/cli/artifacts/setup-web.txt](../apps/cli/artifacts/setup-web.txt).

## Design decisions

1. **Astro Starlight renders; the generator stays the data layer** ([plans/09-decisions.md](../plans/09-decisions.md),
   2026-11-25, replacing the earlier `marked` generator). Search (Pagefind), theming, mobile navigation and the links
   validator come with it; Astro 7.3.1 and Starlight 0.42.0 are the versions yumcss runs. `docs/site` is not a
   workspace package of its own: its dependencies are `@maocode/docs`'s, so no workspace or cycle change.
2. **The registry comes from the real CLI, not from importing plugins**: the pages describe exactly what `mao` serves, generated commands and exposure included. One boot switches every built-in on, for the reference and the catalog alike, so an off-by-default plugin still lists its operations (`checks.run`, `questions.ask`, `runs.storage`, the layout presets); the same run reads a default boot for the switches.
3. **Nothing generated is checked in.** The reference pages are generated Markdown of hundreds of KB
   (`docs/reference/operations.md` 454 KB, `commands.md` 160 KB, `config.md` 105 KB on 2026-11-28), so like the catalog
   data (`catalog.json`), the Starlight content tree, the copied media and the built site
   (`docs/site/src/{content/docs,generated}`, `docs/site/public/{media,reference}`, `docs/site/dist`) they are ignored in
   git: `docs:build` and CI's `node docs/src/main.ts reference` write them before the site and the setup app read them.
   A review of a contract, exposure, command or setting change reads the source that carries it; `docs:check` regenerates
   and validates every page from that source instead of diffing output no person maintains.
4. **The catalog prose is hand-written, the facts are not.** `docs/catalog/<id>.md` holds only what the registry
   cannot know (why you would use it, which evidence to show); defaults, operations, commands and settings come from the
   catalog data the build collects from the registry. A new built-in without a page fails `docs:check`.
5. **Links are checked twice.** The generator resolves every relative link in every source: a rendered README goes to
   its page (with GitHub's heading anchors), an image is copied to `/media/`, any other repository path becomes a GitHub
   URL, and a missing target fails the build. `starlight-links-validator` then fails the build on a broken internal
   link or anchor.
6. **Deterministic output.** Sorted everywhere, scratch paths scrubbed to `<home>`, and Shiki's per-line 500 ms
   tokenizing limit turned off (`astro.config.mjs`): on a loaded machine it cut highlighting short and two builds
   differed. Two builds of the same content now write the same bytes, search index included.
7. **The profile builder is plain DOM, not Effect UI.** It is a docs island with no app shell, server state or routing;
   it imports only `profile-builder.ts` (no Effect), so the page stays small. The product UI rule (Effect UI) applies to
   `apps/web`.
8. **One page, two modes.** The static site cannot apply anything; `mao setup --web` serves the same build and only
   adds the API. The apply path is `config.import` / `profiles.import` / `profiles.use` through the kernel, so it
   changes exactly what the CLI, an agent or MCP would.

## Tests

`pnpm exec vitest run docs apps/cli/test/setup-web.test.ts`:

1. `reference.test.ts`: the reference pages from a fixed registry (generated commands, destructive and internal
   classification, input flags, setting defaults/scopes, pipes escaped, byte-stable); the Starlight content: link
   rewriting (rendered READMEs with anchors, served schemas, copied images, forge URLs, code left alone), front matter,
   missing targets reported, byte-stable; includes expand; golden rules extraction.
2. `catalog.test.ts`: entry parsing and its refusals; `validate` fails on a built-in without a page, a page without a
   built-in, an unknown key setting or file; the rendered page; the profile builder's changes, export document, set
   commands, profile file (decoded with `UserProfileFile`), share strings (gunzipped back), URL fragment round trip,
   presets and the start-from-installation state.
3. `docs-current.system.test.ts`: `node docs/src/main.ts check` exits 0 with no reference page on disk (they come from
   the registry), and exits 0 on a hand-edited copy too: a gitignored page is regenerated, never diffed.
4. `build-deterministic.system.test.ts`: two `astro build`s of the same content write identical files (980+).
5. `serve.system.test.ts`: `docs:serve --port 0` serves `/`, page routes with and without a trailing slash, the 404 page
   with status 404, refuses `..`; it opens a browser when `MAOCODE_OPEN=1` (through `BROWSER`) and not from a pipe.
6. `site.system.test.ts` (Chromium, desktop 1280 and phone 390): the catalog index lists the built-ins, a catalog page
   shows its use cases, screenshots and terminal recordings, the builder diff follows toggles and a setting, survives a
   reload, and the strings it prints preview the same three changes in a real `mao config import` and
   `mao profiles import`.
7. `setup-web.system.test.ts`: `mao setup --web` answers 401 to a call with no session and 403 to a session with another
   Origin or another CSRF token, previews without writing, applies once, refuses a drifted plan with 409 and writes
   nothing, saves and uses a profile; then Chromium walks Check → Preset → Review → Apply → Done on both viewports of
   the docs builder (`--page builder`, built first, whether or not the checkout also has a setup app), and walks the
   setup app (`apps/setup`, built first) from its welcome step to done, whose `/` is the setup app by default.
8. `apps/cli/test/setup-web.test.ts`: the request guard (Host, Origin, POST without Origin, session and CSRF token).
9. `guide/hello-plugin/test/hello.test.ts`, `hello-plugin.system.test.ts`, `hello-panel.test.ts`: the executable guide.
10. `command-mentions.test.ts`, and the `docs:check` gate it feeds: every `mao …` an Overview, Start, Guides or catalog
    page tells someone to run names a command the registry publishes (`/start/quick-start (line 65) mentions mao thread
    list, which is not a command`); a shell block's command lines count, a terminal recording does not, and the
    plugin-author guide may run the `hello` plugin it writes. A catalog page renders its plugin's description, so a
    description that names a group instead of a command is fixed at the source (`packages/runtime/src/*-builtin.ts`)
    and the generated reference refreshed.
11. `quick-start.system.test.ts`: every `<!-- doc-run -->` block of the two Start pages runs on one scratch installation
    with nothing configured and no account on the machine (no token, network or model), exits with the code its tag
    documents (`<!-- doc-run -->` is 0, `<!-- doc-run: exit 1 -->` a run the page promises ends non-zero, with its
    `error:` and `hint:` recorded), and prints what
    [quick-start.transcript.txt](start/quick-start.transcript.txt) holds; regenerate that file with
    `MAOCODE_SCREENSHOTS=1`. Every shell block must carry `<!-- doc-run -->`, `<!-- doc-run: exit N -->` or
    `<!-- doc-skip: <reason> -->`, so a new block cannot go untested.

Screenshots (`MAOCODE_SCREENSHOTS=1`): [artifacts/](artifacts/) `{desktop,phone}-catalog-*`, `-builder-*`, `-setup-*`.

## Open

1. No short GIF/webm clips yet: the catalog shows the existing screenshots and recordings. Playwright can record video
   of the browser tests (`recordVideo`); converting to small GIFs needs ffmpeg, which is not wired.
2. Deploy, per-branch previews and versioned docs stay `CANDIDATE` ([plans/19-docs-site.md](../plans/19-docs-site.md)).
3. `mao setup --web --page builder` serves `docs/site/dist` from the checkout: an installed `mao` without the checkout
   has no page to serve until the site ships with the CLI (the command answers with the `docs:build` hint).
4. Feature-level descriptions (where it lives, how to try it, one screenshot per feature, as dshfiles' `features.json`
   does) are VISION 2.12; the catalog has them per plugin only.
