# Agent browser plan

Versioned from `/Users/astahmer/dev/maocode-threads/thread-410c9f/.tmp/plans/agent-browser.md` (tracker G2). The scratch
plan holds the candidate table and the OpenCode Browse evidence; this file holds what we decided and what landed.

## Decision: Playwright sidecar first

**PREFERRED 2026-11-29:** the first adapter is Playwright behind a worker-side process seam. Playwright is already the
repository's real-browser dependency (tests and `verification/`), needs no second autonomous agent loop, and gives a
fresh context per launch, so one thread's session can be a process this installation started. This is an implementation
choice, not a measured speed claim: no benchmark compares the candidates yet.

| Candidate | Verdict | Why |
| --- | --- | --- |
| [Playwright MCP](https://github.com/microsoft/playwright-mcp) Apache-2.0 | adapt | The engine and the role/name modelling, behind our own typed seam. No MCP code copied. |
| [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) Apache-2.0 | defer | Strong debugging surface, Chromium-only; a second adapter, no measurements yet. |
| [agent-browser](https://github.com/vercel-labs/agent-browser) Apache-2.0 | defer | Compact refs are worth comparing; process and token cost unmeasured. |
| [OpenCode Browse](https://github.com/anomalyco/browse) MIT | adapt ideas | Ref and human-handoff patterns only. Its relay drives a signed-in profile, which is not the isolated default, and its extension link is unencrypted. |

Consequence: the adapter is a `BrowserDriver` seam (`plugins/agent-browser/src/driver.ts`). A second adapter implements it
and the operations do not change. Nothing here copies vendor code.

## Operations and authority

**MUST:** Schema operations, exposed once through the registry, so agents, MCP, CLI and the palette get them from one
declaration: `browser.navigate`, `browser.snapshot`, `browser.click`, `browser.fill`, `browser.screenshot`,
`browser.console`, `browser.network`, `browser.close`. Mutations say in their description that they run only when the user
asked. Refusals are `BrowserRefused { message, hint }` and every hint names a command or a setting, never a dead end.

**MUST:** off by default (`agent-browser.enabled`), because it spends a browser process and machine time and because the
isolation the plan owes is not proven. On, navigation off loopback passes an `admit` guard that asks a person
(`Verdict.ask`): leaving this machine is a decision, not a default.

**MUST:** a ref belongs to the snapshot that minted it (`g<generation>e<n>`), so a ref from an older snapshot matches no
element and is refused with "take a new snapshot". Snapshot, screenshot and console/network output are untrusted, bounded
(200 nodes, 100 console/network entries, 160 characters per name or line) and never logged.

## Lifecycle

**MUST:** one sidecar process per thread, started lazily by the first call that needs it. The supervisor owns the child,
its isolated profile and the stdin/stdout JSON framing; closing a thread closes the process and removes the profile. The
profile is always a directory this installation created (system temp by default); a `profileRoot` inside a browser people
sign in to is refused, and there is no fallback to the user's browser.

**MUST:** a browser context is not an OS sandbox. Egress, host filesystem access, portal grants and a real sandbox are
chunk 3 and stay unproven until tested; the plugin is off by default until they are.

## Chunks and files

1. **Landed (chunk 1)** — `plugins/agent-browser/{package.json,src/{contracts,protocol,driver,sidecar,supervisor,plugin,index}.ts}`
   and `test/sidecar.system.test.ts` with `test/fixture/index.html`; `packages/transport/test/no-node-imports.test.ts`
   (the child is listed with the other child scripts); `tooling/knip/caps.json` (the new workspace's baseline).
2. **Runtime builtin and live panel** — register the plugin as a runtime builtin (distribution list, loader, exposure) so
   the operations reach agents, MCP, CLI and the palette; then `plugins/agent-browser-web/` plus its island and one layout
   contribution: authenticated, bounded, view-only frames beside the thread, reconnect and backpressure, two independent
   panels, desktop and 390 px proof.
3. **Worker and portal integration** — capability selection, thread authority via the members guard, scoped portal
   grants for a thread's own dev server, redirect and subresource policy, OS sandbox and egress proof.

Thread teardown today is `browser.close` plus the plugin scope's `closeAll`. Observing `threads.archive` / `threads.purge`
to close a thread's browser is part of chunk 2, where the panel owns the visible lifecycle. Until the builtin is
registered, no channel serves these operations: the plugin is real and tested, and deliberately not loaded yet.

## Proof (chunk 1)

`pnpm exec vitest run plugins/agent-browser/test/sidecar.system.test.ts`: a real Vite fixture page on an ephemeral port,
the real sidecar child, navigate → snapshot refs → click → the page's own text changed, console and request metadata,
two threads with different pids and profiles, then `ps` finds no process and the profile directory is gone. Also: a
signed-in profile root is refused, and the plugin off by default refuses every operation with the setting to turn on.

## Why everyone wraps Playwright (2026-11-29)

Owner, 2026-11-28 22:01: "just going with pw feels kinda weird cause why would they all reimplement a wrapper… feels like
we missed somth no?" Short answer: nobody reimplements the browser. They reimplement the agent-facing half of it — a page
description an LLM can act on (an accessibility tree with snapshot-scoped refs), a waiting rule so a click that arrives
before hydration fails loudly instead of silently, and one process plus one profile per task. Playwright is the cheapest
way to get all three across Chromium, Firefox and WebKit; the three projects that walked away from it wrote those layers
themselves and gave up at least one of them. What we did miss is smaller and in our own code: the sidecar hand-rolls a
snapshot Playwright already ships (§ "What this changes").

### Playwright is not a CDP wrapper

Read from the installed `playwright-core@1.65.1` (`node_modules/.pnpm/playwright-core@1.65.1/node_modules/playwright-core/lib/coreBundle.js`):

- Chromium: `chromeArguments.push("--remote-debugging-pipe")`.
- Firefox: `firefoxArguments.push("-juggler-pipe")`, and `if (args.find(arg => arg.startsWith("-juggler"))) throw new
  Error("Use the port parameter instead of -juggler argument")`. Juggler is a protocol Playwright implements **inside** a
  patched Firefox (`browser_patches/firefox/juggler/`), not CDP.
- WebKit: `const webkitArguments = [isWSL ? "--remote-debugging-port=0" : "--inspector-pipe"]`, against its own WebKit
  embedder (`browser_patches/webkit/embedder/Playwright/`).
- WebDriver BiDi is in the tree (`server/bidi/bidiConnection.ts`, vendored `third_party/bidiProtocol*.ts`, a comment
  pointing at w3c/webdriver-bidi#321) and is still not the path its own builds take.

Three engines, three protocols, patched builds acquired for you, and no port listening. "Wrap Playwright" is a fair
description of what the ecosystem does, and an unfair description of what Playwright is.

| Protocol         | What it is                                                                                  | What it gives                                                                                         | What it costs                                                                                                                        | Who speaks it                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| CDP              | Chromium's own devtools protocol, versioned per Chrome release, over a pipe or a websocket  | Everything Chrome can do, per domain, as raw events                                                   | Chromium only; no actionability model; no accessible-name computation; a script-level API an LLM cannot call one step at a time       | Puppeteer, `chrome-devtools-mcp`, `agent-browser`, browser-use 1.0, Stagehand v4, obscura, lightpanda      |
| Playwright       | A library, three patched browser builds, and three protocols behind one API                  | Cross-engine; the actionability matrix; aria snapshot with refs; role/text/layout locators; emulation | Its own API churn (1.65.1 here); a browser download; one process per browser                                                          | `playwright-mcp`, steel, camofox, shortest, e2e-inc, expect, llm-scraper, playwright-bdd, lost-pixel, …   |
| WebDriver BiDi   | The W3C bidirectional standard (WebSocket), the intended replacement for classic WebDriver    | A standard, so N engines and no vendor lock                                                          | Not finished for what Playwright needs                                                                                               | Puppeteer (Firefox path), WebdriverIO 9, Selenium, `agent-browser`'s Firefox engine                       |

### What a raw driver has to rebuild, and therefore why the wrappers exist

1. **Actionability.** Playwright publishes the matrix: `click` needs Visible + Stable + Receives Events + Enabled + Not
   Inert; `fill` needs Visible + Enabled + Editable + Not Inert; `focus` needs none. A raw CDP click is one
   `Input.dispatchMouseEvent` — hit-testing, occlusion, animation stability and inertness are yours.
   ([actionability.md](https://raw.githubusercontent.com/microsoft/playwright/HEAD/docs/src/actionability.md))
2. **An ARIA snapshot engine, not `Accessibility.getFullAXTree`.** Playwright's snapshot is injected JS
   (`packages/injected/src/ariaSnapshot.ts`) building `{root, refs: Map<Element,string>}` from role utilities, DOM and
   computed styles, then rendered as YAML. That ref map *is* the `target` / `uid` / `[ref=e1]` scheme every tool below
   inherits. ([aria-snapshots.md](https://raw.githubusercontent.com/microsoft/playwright/HEAD/docs/src/aria-snapshots.md))
3. **The ref lifecycle.** A ref describes the page at snapshot time and must die on navigation or DOM change, so every
   step re-snapshots and a stale ref is a loud failure, never a reused handle.
   ([agent-browser.dev/snapshots](https://agent-browser.dev/snapshots))
4. **A locator layer beyond CSS** — role, text, XPath, layout, plus accessible-name matching, all injected code
   (`packages/injected/src/*SelectorEngine.ts`). CDP gives `Runtime.evaluate` and no notion of "the button named Submit".
5. **Emulation, interception, clock, storage, video, PDF, downloads** — the unglamorous 80%, per protocol per engine
   (`packages/injected/src/clock.ts`, `webSocketMock.ts`, `route()`, `third_party/firefoxPrefs.ts` on the BiDi path).
6. **The model-facing serialization, which is the actual product.** `playwright-mcp` sells exactly this: "Uses
   Playwright's accessibility tree, not pixel-based input", "No vision models needed", `browser_snapshot` = "this is
   better than screenshot", and `target` = "Exact target element reference from the page snapshot".
   ([README](https://raw.githubusercontent.com/microsoft/playwright-mcp/HEAD/README.md)) `chrome-devtools-mcp` states the
   rule as a design principle — "Token-Optimized: Return semantic summaries. 'LCP was 3.2s' is better than 50k lines of
   JSON" — and admits the wrapper's other job in one line: "Uses **puppeteer** to automate actions in Chrome and
   automatically wait for action results". ([design-principles.md](https://raw.githubusercontent.com/ChromeDevTools/chrome-devtools-mcp/HEAD/docs/design-principles.md))

### Where the tools do go raw, and what it costs them

| Project                     | What it dropped and what it kept                                                                                                                                                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vercel-labs/agent-browser` | Native Rust CLI over CDP, no Playwright: refs as `@e1 [button] "Submit"`, actionability re-implemented ("A click fails … when the target is hidden, disabled, outside the viewport, or covered by another element"), a daemon per `--session`. Its **Firefox** engine still borrows a standard: WebDriver BiDi plus "Firefox's DevTools accessibility tree". |
| `browser-use/browser-use`   | 1.0 dropped Playwright for "one persistent REPL, the browser-harness helpers and **raw Chrome DevTools Protocol**": "The agent no longer picks one action per step from a DOM dump". The wrapper's opinion had become the bottleneck, so both layers went.                        |
| `browserbase/stagehand`     | v4 "drives Chromium over the Chrome DevTools Protocol and has no Playwright dependency", and says what that costs: "auto-waiting, `getBy*` locators, `expect()`, and route interception **don't exist**". It kept the verb set (`act`/`observe`/`extract`) and re-solved determinism with `act(Action)` replay. |

The pattern is consistent: they drop the *library*, never the *loop* — accessibility tree plus refs, one process per
session, browser acquisition. That is the part of the ecosystem's consensus worth trusting.

### What this changes: our snapshot, not our driver

`plugins/agent-browser/src/sidecar.ts` builds its own tree from `'a[href], button, input, select, textarea, [role]'`,
stamps `data-maocode-ref` into the page to click by, and maps implicit roles by hand. Playwright 1.65.1 already ships
that mechanism, and every tool above rides it:

- `page.ariaSnapshot()` (`types/types.d.ts:2101`) and `page.ariaSnapshotJSON()` (`:2149`, "the same tree … as a free
  form JSON object", with `boxes` from `getBoundingClientRect`).
- an `aria-ref=` locator engine (`coreBundle.js`: `selectorPart("aria-ref", …)`), which is what `playwright-mcp`'s
  `target` and `remorses/playwriter`'s "click by `aria-ref=e5`" both address.

**PREFERRED 2026-11-29:** chunk 2 moves `snapshot` onto `ariaSnapshotJSON` + `aria-ref=` clicks. It deletes the
hand-written role table, stops mutating the page (no more injected attribute), and makes our refs the same generation
boundary we already enforce, with Playwright's role computation instead of ours. It is a change to ~80 lines of the
sidecar, not to the `BrowserDriver` seam, the operations, or the process model.

**Unchanged:** the driver stays Playwright behind the seam; one sidecar process and one isolated profile per thread; off
by default; egress asks a person. Nothing in the survey above found a better fit for an installation that must own its
own browser process, and three attempted alternatives each pay a price we do not want (Chromium-only, or a browser
download we cannot verify, or a REST control plane outside our kernel).

### The starboard survey (2026-11-29)

`stars.astahmer.dev` is a single-page app over an authenticated JSON API (`/api/entries` → 401 for anyone but its owner),
so the corpus was read from the API the starboard is built on: `GET /users/47224540/starred`, 53 pages, **5,219 starred
repos**, snapshot 2026-11-29 ~21:55 CET. Filter: name, description or topics matching
`browser|playwright|puppeteer|webdriver|selenium|cdp|webdriver bidi|headless|browser-automation|computer-use|accessibility tree|dom snapshot|e2e|scraping`,
then a topic/name sweep for computer-use, visual regression, terminal browsers and bypass proxies. 71 rows below.
Excluded as different domains: headless CMS/UI, web frameworks, editors, browser products that are not automation
(Ladybird, zen, helium, ungoogled-chromium), and extractors with no browser (`trafilatura`, `webclaw`, `cheerio`).

Stars and dates are the API's, licenses are its `spdx_id` field (the ones we would actually take were re-read from the
files themselves, noted inline).

| Repo                                                                                                    | ★      | License     | What it is                                                                                      | Verdict   | Why                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ------ | ----------- | ----------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [microsoft/playwright](https://github.com/microsoft/playwright)                                         | 101.3k | Apache-2.0  | The engine we use                                                                               | `ADOPT`   | Already the driver (chunk 1); 1.65.1 is what the sidecar imports.                                                                                          |
| [microsoft/playwright-mcp](https://github.com/microsoft/playwright-mcp)                                 | 40.3k  | Apache-2.0  | MCP server: aria snapshot + refs, pixels as fallback                                             | `ADOPT`   | The contract, not the code: text tree with refs is what our `snapshot`/`click` already model.                                                              |
| [microsoft/playwright](https://github.com/microsoft/playwright) `ariaSnapshot`                          | —      | —           | `ariaSnapshot()` / `ariaSnapshotJSON()` / `aria-ref=`                                           | `ADOPT`   | Replaces our hand-rolled DOM walk and `data-maocode-ref` stamping (§ above).                                                                               |
| [ChromeDevTools/chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp)              | 59.8k  | Apache-2.0  | Puppeteer-driven MCP with traces, insights and 13 heap tools                                     | `DEFER`   | Second adapter candidate (G2 row stands); its "semantic summary over JSON" rule is the one to copy now.                                                    |
| [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser)                               | 54.6k  | Apache-2.0  | Rust CLI over CDP, daemon per session, ref hints for duplicate names                             | `DEFER`   | The ranked next adapter: measure startup, action latency and snapshot tokens against the sidecar before claiming anything.                                  |
| [browser-use/browser-use](https://github.com/browser-use/browser-use)                                   | 122.3k | MIT         | Agent infrastructure; 1.0 dropped Playwright for raw CDP in a persistent REPL                    | `REJECT`  | Its lesson is the one we acted on (drop the library only if you rebuild the loop); nothing adoptable runs in our seam.                                      |
| [browserbase/stagehand](https://github.com/browserbase/stagehand)                                       | 26.2k  | MIT         | Own CDP driver; `act`/`observe`/`extract`, `act(Action)` replays deterministically               | `ADAPT`   | The inference-once/replay-after split (BR4) is worth a design note; we still want the browser library.                                                     |
| [e2e-inc/e2e](https://github.com/e2e-inc/e2e)                                                           | 14.5k  | Apache-2.0  | Playwright engine plus `agent.act/assert/waitFor`; recordings in `.e2e/cache` replay with no model call | `ADAPT`   | Recorded-action replay with `--strict-cache` is the cheapest way to make a UI proof cheap on re-run (BR3).                                                  |
| [antiwork/shortest](https://github.com/antiwork/shortest)                                               | 5.7k   | MIT         | Screenshot + coordinate computer-use loop (`computer_20241022`) over Playwright                  | `REJECT`  | The expensive end of the same loop; our `snapshot` + `click` is the cheap version, and it needs a vision model per step.                                   |
| [web-infra-dev/midscene](https://github.com/web-infra-dev/midscene)                                     | 15.8k  | MIT         | Vision-only: "reads screenshots rather than code", locates canvas/icon-only/iframe targets        | `ADAPT`   | A fallback for the surfaces an aria tree cannot name, off by default because it spends a model call per action (BR9).                                       |
| [alibaba/page-agent](https://github.com/alibaba/page-agent)                                             | 29.8k  | MIT         | In-page JS GUI agent: "no headless browser", text DOM manipulation, no screenshots                | `REJECT`  | No process to own, no console/network, nothing before the page script runs: the opposite of an isolated sidecar.                                            |
| [millionco/expect](https://github.com/millionco/expect)                                                 | 3.6k   | NOASSERTION | Playwright + subagents; `--cdp`, `--profile`, cookie extraction from the system browser           | `REJECT`  | Its pairing flags are the shape of the pairing feature we deferred, but extracting the user's cookies is exactly what our profile rule forbids.             |
| [remorses/playwriter](https://github.com/remorses/playwriter)                                           | 4.1k   | MIT         | Chrome extension + CLI: Playwright snippets in a localhost sandbox over `chrome.debugger`        | `REJECT`  | Attach-to-the-user's-browser, `aria-ref` clicking, and the reason not to: Chrome 136 shows a remote-debugging dialog an agent cannot click.                |
| [remorses/tuistory](https://github.com/remorses/tuistory)                                               | 370    | none        | "tmux for agents": relay daemon, `read`, `wait <text>`, `wait-idle`, `snapshot --trim`           | `ADAPT`   | Names the two verbs our op list lacks — read and wait-until — and puts them in a per-thread daemon, which is our architecture (BR5).                       |
| [yovanoc/effect-cdp](https://github.com/yovanoc/effect-cdp)                                             | 17     | MIT (declared, no LICENSE file) | Typed CDP client for Effect, 58 domains generated from `devtools-protocol`, Effect 4 RC          | `DEFER`   | The transport if a CDP-only path is ever wanted; no browser or profile management, RC dependency, and a license claim with no file behind it.              |
| [antithesishq/bombadil](https://github.com/antithesishq/bombadil)                                       | 3.3k   | MIT         | Property-based UI fuzzer with its own CDP library; `Fingerprint{role, accessibleName, testId}`    | `ADAPT`   | Stable node identity for refs (BR8); its state extraction is a snapshot by another name.                                                                    |
| [amontlabs/lcu](https://github.com/amontlabs/lcu)                                                       | 2.6k   | MIT         | Codex computer-use runtime: OS accessibility tree (AT-SPI), per-app approval gating              | `REJECT`  | A different sense — no DOM, no console/network; the per-app approval gate is the only idea to keep (BR19).                                                  |
| [trycua/cua](https://github.com/trycua/cua)                                                             | 33.3k  | MIT         | Computer-use drivers, cross-OS sandboxes and benchmarks for training/eval                        | `REJECT`  | Sandbox shapes belong to chunk 3, and its subject is the desktop, not a page.                                                                                |
| [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop)                               | 27.4k  | Apache-2.0  | Computer-use CLI for desktops — the same idea as `agent-browser`, one OS up                      | `REJECT`  | Nothing for the browser plugin; relevant only if a desktop subject ever exists.                                                                              |
| [bytebot-ai/bytebot](https://github.com/bytebot-ai/bytebot)                                             | 11.1k  | Apache-2.0  | Self-hosted desktop agent in a containerized Linux desktop                                        | `REJECT`  | Container-as-desktop, last pushed 2025-09-12; our chunk 3 owns sandboxing with our own egress proof.                                                        |
| [nut-tree/nut.js](https://github.com/nut-tree/nut.js)                                                   | 2.9k   | none        | Native desktop control/UI testing from Node                                                      | `REJECT`  | OS input, no browser, unlicensed.                                                                                                                          |
| [mishushakov/llm-scraper](https://github.com/mishushakov/llm-scraper)                                   | 7.0k   | MIT         | LLM over a Playwright page in 6 formats (html, raw, markdown, text, image, custom)                | `ADAPT`   | Confirms "read" is a format choice on our snapshot, not a new capability: add markdown/text options, no dependency.                                        |
| [apify/crawlee](https://github.com/apify/crawlee)                                                       | 26.6k  | Apache-2.0  | Crawler framework with a browser pool, sessions and TLS fingerprinting                            | `REJECT`  | Built for crawling at scale and for not being blocked; only its crash-restart pool idea transfers.                                                          |
| [firecrawl/firecrawl](https://github.com/firecrawl/firecrawl)                                           | 212.9k | AGPL-3.0    | Scrape/map/crawl locally; `Interact` sessions and `Agent` are cloud-only                          | `REJECT`  | Hosted session handoff confirms the shape (a session id you keep acting on) but its acting surface is a prompt per call.                                    |
| [steel-dev/steel-browser](https://github.com/steel-dev/steel-browser)                                   | 8.0k   | Apache-2.0  | Session server: REST `:3000` + CDP `:9223`, both unauthenticated                                 | `REJECT`  | A REST control plane outside our kernel, and "no authentication" is disqualifying for anything a thread reaches.                                            |
| [pinchtab/pinchtab](https://github.com/pinchtab/pinchtab)                                               | 10.6k  | MIT         | Go binary: Server→Instance→Profile→Tab→Bridge over REST, drives an existing Chrome               | `ADAPT`   | Its profile↔instance↔tab model is the cleanest statement of our thread model; the daemon is not.                                                          |
| [jo-inc/camofox-browser](https://github.com/jo-inc/camofox-browser)                                     | 12.6k  | MIT         | REST `:9377` over Camoufox via Playwright, 31 MCP tools, per-user profiles, traces               | `REJECT`  | Stealth stack plus its own protocol; its HTTP↔MCP parity gate is a good check on our exposure.                                                             |
| [redf0x1/camofox-browser](https://github.com/redf0x1/camofox-browser)                                   | 461    | MIT         | Fork: per-user persistent profiles, quotas (max sessions/tabs), loopback-only + API key + private-network block | `ADOPT`   | Per-thread quotas and hardened defaults, written down where our plan has one sentence about `profileRoot` (BR11).                                          |
| [CloakHQ/CloakBrowser](https://github.com/CloakHQ/CloakBrowser)                                         | 34.0k  | MIT         | Patched Chromium + Playwright drop-in + `cloakserve` with per-seed processes                     | `REJECT`  | Every launch fetches a license key from the vendor's server; anti-detection is not our problem.                                                            |
| [daijro/camoufox](https://github.com/daijro/camoufox)                                                   | 14.0k  | MPL-2.0     | Anti-detect Firefox build, driven by Playwright over Juggler                                     | `REJECT`  | Still Playwright, still Juggler, plus a fingerprint-spoofing engine we do not want.                                                                        |
| [Kaliiiiiiiiii-Vinyzu/patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright)                   | 5.3k   | Apache-2.0  | Fork of the Playwright driver, undetected, Chromium only                                        | `REJECT`  | It drops `Runtime.enable` and disables the console API — it would break our `browser.console` (BR14).                                                      |
| [lightpanda-io/browser](https://github.com/lightpanda-io/browser)                                       | 42.7k  | AGPL-3.0    | Zig engine with CDP **and** WebDriver BiDi **and** an MCP server, session per connection          | `DEFER`   | A cheap per-thread engine behind `connectOverCDP`, but AGPL and no documented on-disk profile story.                                                       |
| [h4ckf0r0day/obscura](https://github.com/h4ckf0r0day/obscura)                                           | 38.1k  | Apache-2.0  | Rust engine, Playwright/Puppeteer "drop-in" via `connectOverCDP`, worker pool with per-worker `--storage-dir` | `DEFER`   | The closest analogue to thread-per-browser at the engine level; use without `--stealth`, coverage is the risk.                                             |
| [cloudflare/kitesurf](https://github.com/cloudflare/kitesurf)                                           | 2.7k   | Apache-2.0  | Browser engine on Workers; a CDP endpoint, "not a full Chrome implementation"                    | `REJECT`  | Needs paid Dynamic Workers, and its local `workerd` is explicitly not a hardened sandbox — no good for chunk 3's proof.                                    |
| [FlareSolverr/FlareSolverr](https://github.com/FlareSolverr/FlareSolverr)                               | 16.3k  | MIT         | Proxy `:8191` over Selenium + undetected-chromedriver, HTML in / HTML out                        | `REJECT`  | Challenge solving only: no navigation, no interaction, nothing a `BrowserDriver` can wrap.                                                                 |
| [unixfox/pupflare](https://github.com/unixfox/pupflare)                                                 | 460    | WTFPL       | Proxy that fetches a URL through Camoufox until the challenge clears                             | `REJECT`  | Same category; WTFPL on a stealth proxy is the only notable thing.                                                                                         |
| [scrapfly/typescript-scrapfly](https://github.com/scrapfly/typescript-scrapfly)                         | 23     | NOASSERTION | SDK for a paid unblocking/scraping API                                                           | `REJECT`  | A vendor client with no local browser and an API key; wrong direction entirely.                                                                            |
| [germondai/trawl](https://github.com/germondai/trawl)                                                   | 1.2k   | AGPL-3.0    | Self-hosted scraping engine, bypasses CF/Turnstile/reCAPTCHA                                     | `REJECT`  | CAPTCHA bypass, AGPL.                                                                                                                                      |
| [VeNoMouS/cloudscraper](https://github.com/VeNoMouS/cloudscraper)                                       | 6.8k   | MIT         | Python module that bypasses Cloudflare's anti-bot page                                           | `REJECT`  | Not a browser at all.                                                                                                                                      |
| [dgtlmoon/changedetection.io](https://github.com/dgtlmoon/changedetection.io)                           | 36.1k  | Apache-2.0  | Page monitoring service, Playwright as one paid content fetcher                                  | `REJECT`  | A standing monitoring product; the Playwright fetcher is a subscription feature.                                                                            |
| [jlandure/alpine-chrome](https://github.com/jlandure/alpine-chrome)                                     | 2.1k   | Apache-2.0  | Headless Chrome docker images                                                                    | `REJECT`  | Containerization belongs to chunk 3, and the image is the user's problem to pin.                                                                           |
| [kdzwinel/betwixt](https://github.com/kdzwinel/betwixt)                                                 | 4.5k   | MIT         | Debugging proxy built on the DevTools Network panel                                              | `REJECT`  | Last pushed 2021; our `browser.network` op already reads the same data inside the sidecar.                                                                 |
| [ogulcancelik/herdr-browser](https://github.com/ogulcancelik/herdr-browser)                             | 363    | MIT         | Chromium frames via CDP screencast into a terminal pane; "no longer maintained"                  | `ADAPT`   | The screencast-not-screenshots idea is the honest way to build the chunk 2 live panel (BR10); the code is dead.                                             |
| [zenbu-labs/terminal-browser](https://github.com/zenbu-labs/terminal-browser)                           | 5.1k   | MIT         | "A real browser inside your terminal" — the successor                                                     | `DEFER`   | Read it when the panel starts; its frame transport is the same question as our view-only frames.                                                           |
| [fathyb/carbonyl](https://github.com/fathyb/carbonyl)                                                   | 19.6k  | BSD-3-Clause | Chromium rendered into a terminal                                                                 | `REJECT`  | Rendering, no automation surface.                                                                                                                          |
| [openreplay/openreplay](https://github.com/openreplay/openreplay)                                       | 13.2k  | NOASSERTION | Self-hostable session replay, cobrowsing, product analytics                                       | `DEFER`   | Session replay is one way to give a thread a view-only browser frame; read before choosing a panel transport.                                              |
| [puppeteer/puppeteer](https://github.com/puppeteer/puppeteer)                                           | 95.9k  | Apache-2.0  | "High-level API to control Chrome or Firefox over CDP or WebDriver BiDi"; Chrome still defaults to CDP | `REJECT`  | Same layer, weaker cross-engine story; its BiDi note ("not all CDP features are supported yet") is the citation we need for deferring BiDi (BR18).         |
| [webdriverio/webdriverio](https://github.com/webdriverio/webdriverio)                                   | 9.9k   | MIT         | WebDriver + BiDi test framework, mobile through Appium                                          | `REJECT`  | Standards-based and engine-agnostic, but no isolated-profile agent surface and no aria-ref loop; the runner is not our gap.                                  |
| [vitalets/playwright-bdd](https://github.com/vitalets/playwright-bdd)                                   | 840    | MIT         | Gherkin compiled into native Playwright tests, keeping screenshots/traces/sharding                | `ADAPT`   | Only if a UI change's receipt should be a readable `.feature`; adds a second place to lie (step glue).                                                     |
| [currents-dev/playwright-best-practices-skill](https://github.com/currents-dev/playwright-best-practices-skill) | 445    | MIT         | Agent skill: 57 reference docs on locators, waiting, visual regression, flakiness                 | `ADOPT`   | Ship a subset (locators, assertions-waiting, visual-regression, flaky-tests) with our verification skill; it is exactly what an agent gets wrong alone. |
| [getzenai/playwright-coding-agent-reporter](https://github.com/getzenai/playwright-coding-agent-reporter) | 4      | MIT         | Reporter: per failure, code line + page state + recent actions + screenshot paths                | `ADOPT`   | The shape of a UI proof artifact we lack (BR6); Markdown only, so we define the JSON ourselves.                                                            |
| [kettanaito/playwright-persona](https://github.com/kettanaito/playwright-persona)                       | 135    | MIT         | Declarative auth personas with isolated per-test sessions                                        | `DEFER`   | Becomes relevant the day a verified surface needs a login; not before.                                                                                     |
| [lost-pixel/lost-pixel](https://github.com/lost-pixel/lost-pixel)                                       | 1.7k   | MIT         | Visual regression (Playwright/Puppeteer/Storybook) with a self-hosted or SaaS diff                    | `DEFER`   | A screenshot baseline is the one piece of visual proof we do not keep; read before inventing it.                                                           |
| [reg-viz/reg-suit](https://github.com/reg-viz/reg-suit)                                                 | 1.3k   | MIT         | Visual regression tool with storage backends                                                    | `REJECT`  | Same niche as lost-pixel with older plumbing.                                                                                                              |
| [harlan-zw/unlighthouse](https://github.com/harlan-zw/unlighthouse)                                     | 5.0k   | MIT         | Runs Lighthouse across a site, writes artifacts + UI                                             | `ADAPT`   | Cheap extra numbers (perf/a11y/SEO) in an artifact an agent can read; never the primary proof.                                                             |
| [gbasin/dejank](https://github.com/gbasin/dejank)                                                       | 31     | none        | Agent skill: 18 React jank anti-patterns + a "Playwright probe" evidence path                     | `ADAPT`   | A pre-flight checklist for "will this change flicker", and a probe-first evidence pattern; read it, no install.                                            |
| [pirate/improv](https://github.com/pirate/improv)                                                       | 21     | none        | Chrome extension where the model writes userscripts for the live page, with approval gates        | `REJECT`  | Extension UX, not headless, not assertable; the approval gate is already our `Verdict.ask` pattern.                                                        |
| [arthurfiorette/jev-playwright](https://github.com/arthurfiorette/jev-playwright)                       | 7      | MIT         | Selects E2E tests from a git diff using a hosted model                                           | `REJECT`  | "Secrets in diffs or test source are not redacted", and "a green run can execute zero E2E tests" — a leak plus a false green (BR17).                       |
| [mattpocock/xstate-test-playwright](https://github.com/mattpocock/xstate-test-playwright)               | 23     | none        | Two helpers gluing `@xstate/test` path plans to Playwright, xstate v4 era                        | `REJECT`  | Abandoned demo; no README, no assertions, no reporting.                                                                                                    |
| [fareskid/scenelock](https://github.com/fareskid/scenelock)                                             | 1      | none        | Claimed canvas-first deterministic UI testing                                                   | `REJECT`  | The repository 404s on `raw.githubusercontent.com` and on github.com: not public, so not assessable and not usable.                                        |
| [adriancooney/puppeteer-heap-snapshot](https://github.com/adriancooney/puppeteer-heap-snapshot)         | 1.3k   | MIT         | Fetches and queries V8 heap snapshots                                                            | `REJECT`  | The author's own warning: "1mb - 250mb" snapshots and an unoptimized traverser; scraping JS memory, not verifying UI.                                     |
| [ghostery/adblocker](https://github.com/ghostery/adblocker)                                             | 1.0k   | MPL-2.0     | Embeddable adblocker (also a Puppeteer integration)                                              | `REJECT`  | Blocking third-party ads makes screenshots steadier but proves a different page than the user sees.                                                        |
| [testcontainers/testcontainers-node](https://github.com/testcontainers/testcontainers-node)             | 2.7k   | MIT         | `@testcontainers/selenium`: Selenium in Docker, optional ffmpeg recording                        | `REJECT`  | Three dependencies for what `playwright screenshot` already emits.                                                                                         |
| [artilleryio/artillery](https://github.com/artilleryio/artillery)                                       | 9.1k   | MPL-2.0     | Load testing, Playwright as one engine                                                           | `REJECT`  | Load, not correctness.                                                                                                                                     |
| [PostHog/posthog](https://github.com/PostHog/posthog)                                                   | 41.2k  | —           | Analytics platform; its `cdp` topic is *customer data platform*                                  | `REJECT`  | Caught by the topic filter, not browser automation — recorded here so the search is auditable.                                                             |
| [gotenberg/gotenberg](https://github.com/gotenberg/gotenberg), [jasy](https://github.com/jasy-pdf/jasy), [takumi](https://github.com/kane50613/takumi), [vmprint](https://github.com/cosmiciron/vmprint), [og-impact](https://github.com/chrisvxd/og-impact), [hyperframes](https://github.com/heygen-com/hyperframes) | 13.7k–21.3k | mixed | Renderers (PDF/video/OG images) whose selling point is *no* headless browser | `REJECT`  | The opposite problem: they avoid a browser. Nothing to take for steering one.                                                                              |

### Verdict

Nothing here replaces Playwright as the driver, so the decision in § "Decision" stands. Three things do change:

1. **The snapshot becomes Playwright's** (`ariaSnapshotJSON` + `aria-ref=`), which is smaller, canonical, and stops us
   mutating the page (chunk 2).
2. **The op list gains a wait.** `remorses/tuistory` shows the two verbs an agent needs from a live subject and we lack:
   read the incremental output, and wait until a condition holds. Polling in the agent loop is the symptom our op list
   causes.
3. **The second-adapter measurement has a ranked order**: `agent-browser` (CDP, Rust, no Node), then
   `chrome-devtools-mcp`, then the engine path (`obscura` Apache-2.0, `lightpanda` AGPL) behind `connectOverCDP`, with
   `effect-cdp` as the transport if a CDP-only sidecar is ever built.

And three things are now explicitly rejected rather than unexamined: anti-detection (a license-key launch, spoofed
fingerprints, and `patchright` would delete the console op), hosted/REST browser control planes (steel, pinchtab,
camofox, kitesurf, firecrawl Interact, scrapfly), and WebDriver BiDi as a driver protocol for now.

## Open

1. **OPEN:** sandbox and egress per platform; whether a person may take control of the panel; retention of screenshots.
2. **DEFERRED:** real-browser pairing (a person's own profile) is a separate feature with its own consent, never a fallback.
3. **OPEN:** measure Playwright sidecar against agent-browser (startup, action latency, snapshot tokens) before claiming
   anything about speed; the 2026-11-29 survey ranks the candidates after it (`chrome-devtools-mcp`, then `obscura` or
   `lightpanda` behind `connectOverCDP`).
4. **OPEN:** measure the snapshot swap — node count and characters for `ariaSnapshotJSON` against today's DOM walk on the
   same fixtures, and check iframe and shadow-DOM coverage, before chunk 2 replaces one with the other.

Resume here: chunk 2 (the live panel); chunk 1 is green.
