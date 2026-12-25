# The VoidZero performance playbook against our setup

Status: `CANDIDATE`, 2026-12-24. Every section has a verdict; five changes were tried, two stay. Source:
<https://perf.voidzero.dev/>, read as a checklist (owner's ask).

Resume here: nothing in progress. What was not measured is in [31-deferred](../31-deferred.md).

## What was tried

Measured on emi-wsl (12 threads, Node 24.22.3) on 2026-12-24, main and the change alternating. Other jobs ran on the host (load 8 to 15), so
single builds vary by a third: read the pairs, not one number.

| Change | Before | After | Verdict |
| --- | --- | --- | --- |
| The web build's YumCSS and narrowed Effect UI imports declare hook filters | 12.8 s | 12.1 s | kept: faster in 11 of 16 pairs (7 of 10 in an earlier round); 46 114 calls into these plugins become 2 214; the 826 built files are the same bytes |
| The dev server's hot plugin parses only a module that can hold a component | 5.7 s | 4.3 s | kept: time in the hook over 3 125 source files, server ones included; 1 476 reach it. The page's start was not timed |
| The CLI build's four module replacements declare a hook filter | 4.39 s | 4.37 s | `REJECTED`: no gain in 26 pairs |
| `experimental.lazyBarrel` in the CLI, web and Worker builds | CLI 3.77 s, web 11.0 s, Worker 1.07 s | 3.93 s, 11.3 s, 1.03 s | `REJECTED`: faster in 5, 5 and 3 of 10 pairs |
| `test.dir` for the acceptance tests | | | `REJECTED` by reading: Vitest's glob library already starts at the pattern's fixed folder |

Rolldown's build report (`devtools: { mode: 'report' }`, one build, not committed) counted the calls. It is worth running again when the
web build slows down.

## The whole checklist

| Section | Verdict | Why |
| --- | --- | --- |
| Oxlint | already have | 1.98.0, with our own rules |
| Oxfmt | already have | 0.83.0 |
| Vite 8 with Rolldown | already have | Vite 8.4.4, Rolldown 1.5.1 |
| Vitest 5 | already have | 5.1.2 |
| tsrs | already have | 7.1.0, four checkers |
| Retire nvm, tsx, ts-node | already have | Node 24 runs `.ts`; fnm pins it |
| tsup to `vp pack` | does not fit | no tsup here; per-package builds are `REJECTED` in [20-build](../20-build.md) |
| Run affected tests on pull requests | already have | `checks.select` and `node --run t` |
| Split the suite across runners | already have | the lander and `test:remote` split by recorded duration |
| Run test files without isolation | already have | `isolate: false` |
| One test file at a time | does not fit | our suites run in parallel by design; the heavy queue limits the load |
| Fix the slowest test phase, Vitest doctor | deferred | the doctor times the whole suite several times, which we never run |
| Narrow the test search | already have | see above; unit and system have several roots |
| Browser behavior in a real browser | already have | Playwright system tests |
| Lint with types and typecheck in one pass | does not fit yet | the typecheck is scoped, cached and sent to the fleet; one pass would lose that. Not measured |
| Agent feedback loop | already have | `node --run t`, `node --run check` |
| Turn an instruction into a lint error, guardrails | already have | `tooling/antislop`, `tooling/tree-rules` |
| Warm up expensive files | deferred | `server.warmup` is unset; whether the first page waits on transforms is unknown |
| Stop re-optimizing dependencies | already have | a listed include with discovery off, held by a test |
| Stop calling a plugin on every module | done for the web | see above; the CLI did not gain |
| Lazy barrels | tried, no gain | see above; most of our own packages do not declare `sideEffects`, which may be why |
| Build report | used once | see above |
| Bundle report | page's own speed | for the threads that own the first load |
| Duplicate dependencies | page's own speed | the store has duplicates; whether two copies reach the page is unknown |
| Fewer files per route (`inlineChunks`) | page's own speed | trades requests for bytes against a tight size budget |
| One edit re-hashes every chunk (`chunkImportMap`) | page's own speed | experimental; the view manifest and the service worker read chunk names |
| First page load | page's own speed | in work elsewhere |
| Keep unchanged dependencies cached | already have | vendor chunks |
| Tree-shakeable library | does not fit | nothing is published to npm |
| Lightning CSS | does not fit | no PostCSS step to replace; YumCSS writes the stylesheet |
| Source maps in Rust | does not fit | no plugin of ours uses MagicString |
| Bundled Dev Mode | does not fit | the dev server stays on sources, `DECIDED` in [20-build](../20-build.md) |
| Server cold start | deferred | the CLI already loads commands lazily, with a compile cache; the server's own start was not profiled |
| Worker startup | does not fit as described | the recipe needs `@cloudflare/vite-plugin`; the Worker is one Rolldown file |
| Replay CI tasks from cache | already have | the test result cache; Turborepo is `REJECTED` in [20-build](../20-build.md) |
| Share the task cache across CI | owner first | a remote cache |
| Set up CI in one step, collapse into Vite+, Husky to `vp staged`, new project | owner first | all move us to `vp` |
| Deploy with one command | owner first | needs `vp` and a hosting choice |
| React Compiler | does not fit | the UI is Effect UI; only the whiteboard plugin ships React, version 18 |
