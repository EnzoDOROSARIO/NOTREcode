# Stack review (2026-11-24)

The user's question: _"Did you pick YumCSS just because it's mine or because it's better? We need the objectively best stack possible."_ This reviews every major choice against its alternatives **for maocode's requirements**: plugin-first, typed contracts, runs on Node / Bun / workerd / browser, fast startup, phone UI, hot reload, durable, and code mostly written by agents. Verdicts are recommendations; only the user changes a decision ([09-decisions.md](09-decisions.md)).

## Summary

| Choice                                      | Verdict                      | One-line reason                                                                                                                                                                        | Switching cost                                   |
| ------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Effect 4.1                                  | **Keep**                     | Schema + Layer + platform services are what make "same plugin on Node/Bun/workerd/browser" and typed cross-process contracts cheap                                                     | Prohibitive (the kernel is built on it)          |
| Foldkit                                     | **Keep**                     | Effect-native Elm architecture: Model/Message is serializable, so Surfaces validate and HMR keeps state                                                                                | Very high                                        |
| Foldkit Plus (bundle/surface/mixins)        | **Keep, watch**              | Gives Bundle/Surface composition we would otherwise write; one maintainer, 0.x, peer range already lags Foldkit                                                                        | Medium (~5 modules of composition code)          |
| YumCSS                                      | **Keep, with exit criteria** | Measurably better than Tailwind v4 for agent-written, token-only code (6/7 vs 0/7 mistakes caught, same CSS size); weakest maturity in the whole stack                                 | Low–medium (181 `css.class` calls, mechanical)   |
| Plugin styling contract                     | **Change** (shipped)         | Token CSS variables were hashed (`--np6zux`), so a plugin styled with plain CSS or Tailwind could not use maocode tokens; the preset now emits authored `--mao-*` names light and dark | Done (preset + `createCss` option + docs + test) |
| XState v6 beta                              | **Keep**                     | Two small machines; leaks into the web bundle through `@maocode/runs` contracts (fix, not a stack change)                                                                              | Low                                              |
| SQLite via `effect/sql` (`node:sqlite`, DO) | **Keep**                     | Zero-service local storage with one SQL API across Node/Bun/DO; libSQL/PGlite are later plugins, not replacements                                                                      | Medium                                           |
| vitest 5 + `@effect/vitest`                 | **Keep**                     | Default for Vite/Effect projects; layer-scoped tests                                                                                                                                   | Medium                                           |
| oxlint + oxfmt                              | **Keep**                     | Fast, custom rules (`no-restricted-imports` for `node:*`) already load-bearing; oxfmt is 0.x                                                                                           | Low                                              |
| tsrs (TS 7)                                 | **Keep**                     | 1.54 s vs 4.26 s for `tsc` 7.0.2 on the repo, same diagnostics; `typecheck:tsc` is the fallback                                                                                        | Trivial                                          |
| rolldown                                    | **Keep**                     | Vite 8's own bundler; one bundler for CLI and web                                                                                                                                      | Low                                              |
| Node 24 dev / Bun binary for release        | **Keep** (already measured)  | Bun `--compile --bytecode` 21–45 ms vs Node bundle 46–68 ms warm start ([03-harness.md](03-harness.md#performance-budgets))                                                            | n/a (both supported)                             |
| pnpm 12                                     | **Keep**                     | Catalogs, `patchedDependencies`, supply-chain policy (`minimumReleaseAge`) in use                                                                                                      | Low                                              |

## Evidence base

Measured on an Apple M4 (10 cores) **under heavy load (load average 18)**: wall-clock numbers are noisy and only differences far outside the spread count.

| Measurement                                                                                                                         | Command                                                                                                                        | Result                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| npm maturity                                                                                                                        | `npm view <pkg>`, `api.npmjs.org/downloads/point/last-week/<pkg>`, `gh api repos/…`                                            | table under [Styling](#styling-yumcss)                                                                                                              |
| Same view in YumCSS vs Tailwind v4 (CSS size)                                                                                       | Vite 8.3.8 build of the `ThreadList` styles (14 classes) with the real maocode preset vs an equivalent Tailwind 4.3.5 `@theme` | YumCSS 5 285 B / 1 925 B gzip; Tailwind 5 362 B / 1 755 B gzip                                                                                      |
| Same view: build time                                                                                                               | `hyperfine -N -w 2 -r 12 'vite build -c yum/…' 'vite build -c tw/…'`                                                           | min 2.85 s vs 3.07 s, means 6.97 ± 2.5 s vs 7.86 ± 5.4 s: no difference beyond noise (Vite startup dominates)                                       |
| Same mistakes in both (typo token, off-scale spacing, raw hex, unknown property, unknown condition, raw font size, invalid keyword) | `tsc` 7.0.2 on YumCSS calls; `vite build` with `@tailwindcss/vite` on class strings                                            | YumCSS: **6/7** type errors (misses `display: 'flexx'`). Tailwind: **0/7** reported, build exit 0; 5 silently emit nothing, raw hex and `14px` pass |
| Whole web UI output                                                                                                                 | `buildWeb({ write: false })`                                                                                                   | CSS 22 117 B / 6 374 B gzip (181 `css.class` calls); JS 788 854 B / 246 326 B gzip                                                                  |
| Web JS by package (source bytes via sourcemap, pre-minify share)                                                                    | Vite build with `sourcemap: true`                                                                                              | `effect` 61.6 %, `foldkit` 12.6 %, `xstate` 8.4 %, `foldkit-mixins` 4.7 %, maocode code 8.3 %                                                       |
| Typecheck speed                                                                                                                     | `hyperfine -N -w 1 -r 4` tsrs vs tsc                                                                                           | tsrs 1.54 ± 0.04 s / 949 MiB; tsc 7.0.2 4.26 ± 0.97 s / 2 980 MiB; both 0 errors                                                                    |

Unverified: LLM familiarity is judged from download counts and API shape, not measured; Tailwind lint plugins (`eslint-plugin-better-tailwindcss` `no-unregistered-classes`) would catch some of the 5 silent Tailwind mistakes but were not tried. Verified since: YumCSS `tokenVariableNames: 'authored'` now ships in the web preset, and `apps/web/test/styles.test.ts` builds the app and asserts the declared `--mao-*` variables.

## Styling (YumCSS)

**Candidly:** YumCSS was chosen by the user's direction (it is the user's library), and the alternatives were not measured at the time; [apps/web/README.md](../apps/web/README.md#design) names only Tailwind. The question is whether it would win on merit. On the technical axes that matter for maocode it does; on maturity it is by far the weakest dependency we have.

### Maturity

| Library              | Latest | Published versions / since | Weekly downloads | npm maintainers | Notes                                                                              |
| -------------------- | ------ | -------------------------- | ---------------- | --------------- | ---------------------------------------------------------------------------------- |
| yumcss               | 0.0.0  | 2 / 2026-10-08             | 10               | 1 (the user)    | 0 GitHub stars; 2 bugs found in one day ([upstream-issues.md](upstream-issues.md)) |
| tailwindcss          | 4.3.5  | 2 728 / 2017               | 190 M            | 3               | The default LLMs write                                                             |
| @vanilla-extract/css | 1.21.3 | 157 / 2021                 | 3.8 M            | 5               | Typed theme contracts, scoped classes                                              |
| @stylexjs/stylex     | 0.19.2 | 83 / 2022                  | 2.6 M            | 5 (Meta)        | Atomic, static-only, Babel compiler                                                |
| @pandacss/dev        | 2.6.0  | 1 049 / 2023               | 0.84 M           | 1               | Closest API to YumCSS (object styles, tokens, conditions); codegen                 |

### Fit for maocode

| Axis                         | YumCSS                                                                                | Tailwind v4                                                              | vanilla-extract                                    | Panda                                    | StyleX                                       | CSS modules    |
| ---------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------- | ---------------------------------------- | -------------------------------------------- | -------------- |
| Token-only enforcement       | Type error, measured 6/7                                                              | None at type level; arbitrary values allowed; build silent, measured 0/7 | Only through `vars` discipline; raw values allowed | `strictTokens` types (codegen)           | Possible via typed `StyleXStyles<>`, verbose | None           |
| Runtime cost                 | None (folded at build, enforced by `styles.test.ts`)                                  | None                                                                     | None                                               | None (static) / small runtime if dynamic | Tiny `props()` runtime                       | None           |
| CSS size (same view)         | 1.9 KB gzip                                                                           | 1.8 KB gzip                                                              | not measured (scoped, not atomic: grows per view)  | similar to YumCSS (atomic)               | similar (atomic)                             | grows per view |
| Codegen / extra steps        | none (type inference + Vite plugin)                                                   | none                                                                     | `.css.ts` files                                    | `panda codegen` + PostCSS                | Babel/unplugin                               | none           |
| Agent familiarity            | ~none; but the syntax is plain CSS properties, and the type checker corrects mistakes | highest                                                                  | medium                                             | medium                                   | medium                                       | high           |
| Works with `h.Class(string)` | yes                                                                                   | yes                                                                      | yes                                                | yes                                      | `props()` returns `{className, style}`       | yes            |

Why the type boundary matters more here than elsewhere: agents write most of this UI, and the only feedback loop that scales is `pnpm run typecheck`. With Tailwind, a misspelled token or an off-scale value produces no error anywhere: the element is just unstyled, which an agent only notices from a screenshot. With YumCSS the same mistake fails typecheck in the agent's own loop.

### What plugin authors need from the host

Third-party plugins may style their views however they like (plain CSS, Tailwind, or YumCSS, including its Tailwind-compatible output), so "plugins must adopt YumCSS" is **not** a cost. Verified in the YumCSS docs (`docs/src/content/docs/tailwind/overview.mdx`, `reference/class-name-strategies.mdx`): `tw()` types Tailwind classes against your theme, and `createTwAdapter` (`yumcss/tw`, exported by the installed package) makes `css()` emit Tailwind utilities with Tailwind owning the stylesheet; libraries can ship a prebuilt `yumcss.lib.json` contract.

What every plugin does need, whatever it styles with:

1. **Readable token variables (shipped).** The maocode preset previously emitted hashed custom properties (`:root {--np6zux: var(--\31 e9joow);}`): a plugin written in plain CSS or Tailwind could not say "the maocode foreground color". YumCSS's opt-in (`tokenVariableNames: 'authored'` with the preset's `tokenVariables`) now gives every token group an authored `mao-`-prefixed name (`--mao-color-fg`, `--mao-space-2`…, light and dark), so the plugin contract no longer depends on the host's hashes. Documented in [apps/web/README.md](../apps/web/README.md#styling-a-plugin-view) and guarded by `apps/web/test/styles.test.ts`. Foldkit's theme already did the equivalent (`--fk-accent-default`).
2. **Shipping CSS without rebuilding the host.** A plugin installed at runtime cannot be scanned by the host's build, whatever the engine. It ships its own compiled stylesheet. Hashed atomic classes (YumCSS default, StyleX) and scoped classes (vanilla-extract, CSS modules) cannot collide with the host's; two Tailwind builds can (`.p-1` means whatever each build's theme says, and the later sheet wins), so a Tailwind plugin should use `prefix()`. This is plugin guidance, not a reason to change the host's engine.

### What would make YumCSS objectively win or lose

1. **Wins if:** it gets a real release line (not `0.0.0`) with a changelog, CI type tests under `strict` + `exactOptionalPropertyTypes` (bug 1 would have been caught), and the authored token variables used as maocode's plugin contract. Then it is the best fit on the measured axes.
2. **Loses if:** releases stall, bugs like the two found today keep appearing in the first weeks of use, or type-check cost grows with the preset (watch tsrs time as the preset grows; YumCSS offers `yumcss-codemod css generate` for large catalogs).
3. **Exit plan:** Panda is the nearest replacement (same object syntax, conditions, tokens; the user is its second human contributor, 348 commits), so a switch is a mechanical rewrite of 181 calls plus a codegen step. Tailwind would cost more (every call rewritten as strings) and lose the type boundary. Bus factor: the library and maocode share one owner, so the risk is correlated rather than independent.

## Effect 4.1 (keep)

Short, as requested. Alternatives (plain TS + zod/valibot, tRPC-style stacks) give validation but not the rest: Schema that serializes across processes and to JSON Schema (CLI flags, MCP tools, palette from one declaration), `Layer` for swapping storage/transport per runtime, `Scope` for make-before-break hot reload, `effect/workflow` for durability, and platform services that keep `node:*` out of plugins. Costs: agents mostly know Effect 3, whose APIs differ (mitigated by `~/.references/effect-4.1.0` and the effect skills); Effect is ~62 % of the web bundle's source, and the web JS is 246 KB gzip, which matters on a phone (code-split views before adding more).

## Foldkit + Foldkit Plus (keep; watch Plus)

Foldkit (1.3 k stars, one main author, 545 releases in 14 months) is the only Effect-native UI where Model and Messages are data, which is what makes Surface validation and state-preserving HMR straightforward. Solid/React/Svelte/Lit would bring larger ecosystems and agent familiarity, but plugin UIs would then be components with private state, and the "every UI action is an operation" model would need its own glue. Foldkit Plus is maintained on npm by `doeixd` (41 stars, 57 open issues), is 0.x, and its peers already lag Foldkit (`^0.170.0` vs 0.171, held by `peerDependencyRules`). Keep it for Bundle/Surface/mixins; if it stalls, those modules are small enough to vendor.

## XState v6 beta (keep)

Only two machines use it (`plugins/runs/src/run-machine.ts`, `plugins/threads/src/presence.ts`); v5 is stable (5.33.4) and v6 is `6.0.0-beta.5`. The beta risk is small because usage is small. Robot is smaller but lacks persistence (`xstate/persist` restores runs). Effect-only state would need a hand-written lifecycle. One fix: `plugins/runs/src/contracts.ts` imports `runMachine`, so XState (8 % of web source bytes) ships to the browser through `@maocode/runs`; contracts should export Schemas only.

## Storage: SQLite via `effect/sql` (keep)

`@effect/sql-sqlite-node` 4.1.5 uses `node:sqlite` (no native addon), `@effect/sql-sqlite-do` covers Durable Objects, `@effect/sql-sqlite-bun` covers Bun: one SQL API and zero services, which the local-first `MUST` needs. libSQL/Turso (embedded replicas, remote) and PGlite (Postgres semantics in WASM, a heavier start) are good **plugins** for hosted or sync scenarios (`OPEN` "Hosted storage"), not replacements for the local default.

## Tooling (keep all)

1. **vitest 5 + `@effect/vitest`:** standard, `it.layer` gives real services without mocks.
2. **oxlint 1.95 + oxfmt 0.80:** fast; the `no-restricted-imports` rule for `node:*` is load-bearing. Biome would be one tool for both, but loses oxlint's ESLint-plugin compatibility; ESLint is slower. oxfmt is pre-1.0: pinned exactly, acceptable.
3. **tsrs:** 2.8× faster and 3× less memory than `tsc` 7.0.2 here, same result. Single maintainer and beta tags, so keep `typecheck:tsc` as the reference and run it in CI occasionally.
4. **rolldown 1.3.3:** Vite 8's own bundler; also builds the CLI bundle.
5. **Node vs Bun:** already measured; Node for development and `npx`, Bun-compiled binary for releases. Keep both supported through Effect platform layers.
6. **pnpm 12:** catalogs, exact pins, `patchedDependencies` (used today for YumCSS) and the release-age policy.

## Recommendations

1. **Make token CSS variables a public plugin contract.** Done: readable `--mao-*` names from the preset (YumCSS `tokenVariables` + `tokenVariableNames: 'authored'`), documented for plugin authors in [apps/web/README.md](../apps/web/README.md#styling-a-plugin-view), plus the guidance that runtime-installed plugins ship their own compiled CSS (hashed/scoped classes, or a Tailwind `prefix()`). `apps/web/test/styles.test.ts` fails if a documented variable disappears or a hashed one is declared.
2. **Give YumCSS exit criteria instead of a blank cheque:** a versioned release with type tests under `exactOptionalPropertyTypes`, file the two [upstream issues](upstream-issues.md), and re-review if either recurs; Panda is the fallback.
3. **Trim the phone bundle:** contracts export Schemas only (drops XState from the page), then measure per-view code splitting against a phone budget; Effect is most of the 246 KB gzip.
