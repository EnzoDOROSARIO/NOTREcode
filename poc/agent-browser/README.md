# poc/agent-browser — a per-thread browser for agents (chunk 1 spike)

Proves, with numbers, the two questions the plan leaves open before `plugins/browser` exists: **which engine** a
worker-local browser should run, and — the one that decides the design — **which agent layer** sits on top of it.

The engine is the cheap half. Three engines render the same served maocode page within a factor of ten on launch and
memory, and two of them can read and drive it at all. The layer is the expensive half: the same three tasks cost 30 k
tokens through one layer and 132 k through another, and only some layers can act on an element whose re-render
replaced it.

Not product code. The plugin shape at the bottom of this file (`browser.open`, `browser.snapshot`, `browser.screenshot`,
`browser.act`, `browser.close`, one browser per thread) is what `plugins/browser` would keep.

## Method

Everything below was measured on this Linux box, `taskset -c 12-15`, in the same Chromium 159 (Chrome for Testing)
except where an engine brings its own build:

1. A scratch installation: `MAOCODE_HOME=/tmp/e-browser-home MAOCODE_SCRIPTED_MODEL=… node apps/cli/src/main.ts serve
   --port 7395`, so no `~/.maocode`, no provider key and no token is spent (the scripted model answers every turn).
2. Each run signs in with a fresh single-use `mao web login` link. Signing in is **setup, not a measured step**: the
   tasks start on the signed-in app, and the login link is minted per layer because a code works once.
3. The same three tasks, written once against a small `Layer` interface ([bench/layers.ts](bench/layers.ts)) and run by
   [tasks.ts](tasks.ts):
   - **open a thread** — snapshot, find the row, click it, confirm the timeline;
   - **send a message** — fill the composer, press Send, wait for the conversation to grow (the scripted model replies);
   - **settings › plugins, toggle one** — open Settings, the Plugins tab, toggle the inbox switch, read the state back.
4. **steps** counts every call the layer made after the snapshot the task began with; **bytes** is every character the
   layer handed the model (a `text` content part or CLI stdout), and **≈ tokens** is bytes / 4 — the usual rough
   conversion, not a tokenizer. Time is wall clock around the task.
5. Load average on this box during the runs was **32–54** from other agents' test suites in other workspaces; it is
   written into each log line and it inflates the milliseconds, not the byte counts. Arbitrate on bytes and steps.

Reproduce:

```sh
# terminal 1
MAOCODE_HOME=/tmp/e-browser-home MAOCODE_SCRIPTED_MODEL=/tmp/e-browser-turns.json \
  node apps/cli/src/main.ts serve --port 7395 --host 127.0.0.1

# terminal 2
taskset -c 12-15 node poc/agent-browser/bench.ts     # engines; E_BROWSER_ONLY=lightpanda picks one
taskset -c 12-15 node poc/agent-browser/tasks.ts     # agent layers; E_BROWSER_ONLY=playwright-mcp picks one
pnpm exec vitest run poc/agent-browser               # the plugin shape, against a served page
```

Raw runs: [results/engine-bench.log](results/engine-bench.log), [results/layer-tasks.log](results/layer-tasks.log).

## Engines

Same page (`/`, signed in, a thread list), measured after the page settles. **page RSS** is the whole process tree with
one page open; **ARIA** is what an agent can read in one accessibility snapshot (bytes / nodes); **act ms** is one
role-based click.

| engine                                             | launch ms | idle RSS MB | page RSS MB |   DOM B | ARIA B / nodes | console | net req | shot B | act ms | blocks external | page reachable | left behind |
| -------------------------------------------------- | --------: | ----------: | ----------: | ------: | -------------: | ------: | ------: | -----: | -----: | --------------- | -------------- | ----------: |
| Playwright 1.65.1 + Chromium 1255 (headless shell) |       111 |         281 |         547 | 172 370 |    6 119 / 119 |       0 |      89 | 73 488 |    117 | yes             | yes            |           0 |
| Lightpanda 1.0.6 (own binary, 76.6 MB)             |       365 |    **17.5** |     **102** | 172 286 |    6 099 / 123 |       0 |      75 | 76 194 |    n/a | **no**          | yes            |           0 |
| agent-browser 0.45.0 (own Chromium build)          |     1 919 |       1 586 |       1 641 |  43 074 |   12 907 / 224 |       0 |      95 | 56 693 |     49 | **no**          | yes            |           0 |

Snapshot sizes move with what the app is showing (an open thread renders more than a new-thread tab): across runs the
same page measured 3.3–6.1 KB of Playwright aria snapshot and 74–119 nodes, and agent-browser 6.6–12.9 KB / 123–224
nodes because it includes text nodes. Compare layers on the same run, not across runs.

Launch, from the same log: playwright 111 ms, lightpanda 365 ms, agent-browser 1 919 ms.

What the numbers say:

- **Launch is not the differentiator.** 0.11 s, 0.36 s, 1.9 s: all acceptable for a per-thread browser that opens on
  request, and the difference is paid once per thread.
- **Memory is, and the reason is the build.** Lightpanda renders the same 172 KB DOM and an accessibility tree within 2 % of
  Playwright's in **17.5 MB idle / 102 MB per page** — 5.4× lighter than Playwright per open page. agent-browser idles at **1.58 GB over
  18 processes** because it runs a full Chrome-for-Testing with its own daemon, not a headless shell.
- **Nothing but Playwright offers an origin guard out of the box.** With `context.route` the prototype blocks
  `https://example.com/` and serves the dev server; Lightpanda's CDP server and agent-browser's CLI both navigate
  anywhere. That is an application-level allowlist, not a sandbox (the plan says so, and this spike does not claim
  otherwise), but it is the only guard measured here that works without writing one.
- **Lightpanda cannot act.** It answers CDP navigation, DOM, accessibility and screenshot through Playwright's CDP
  client but has no input surface the generic path can use; its `serve` also has no per-thread process. As a _reading_
  engine for agents it is excellent; as the driver for "click the button the user means" it is not there yet.
- **agent-browser's DOM read was 43 KB against 172 KB** — its `get html body` returns the frame as it stands, and the
  signed-in app was still rendering; that is the honest behaviour of a CLI that does not wait for the app's own ready
  signal.

## Agent layers: the same three tasks, four ways

Each layer drives the same Chromium (except agent-browser, which brings its own) and gets the same tasks. Steps = tool
calls; bytes = what the model had to read.

| layer                                          | task                           |      ok |  steps | model bytes |    ≈ tokens |        ms | what happened                                             |
| ---------------------------------------------- | ------------------------------ | ------: | -----: | ----------: | ----------: | --------: | --------------------------------------------------------- |
| Playwright, raw (aria snapshot + `getByRole`)  | open a thread                  |     yes |      4 |      15 725 |       3 931 |       544 | timeline and composer drawn                               |
|                                                | send a message                 |     yes |      3 |       5 787 |       1 447 |       356 | message reached the conversation                          |
|                                                | settings › plugins, toggle one |     yes |      9 |      98 287 |      24 572 |     3 081 | inbox On → Off ("Disable inbox" → "Enable inbox")         |
|                                                | **all three**                  | **yes** | **16** | **119 799** |  **29 950** | **3 981** | **no refs issued (role + name only)**                     |
| agent-browser CLI (refs `@e12`)                | open a thread                  |     yes |      4 |      34 733 |       8 683 |       294 | timeline and composer drawn                               |
|                                                | send a message                 |     yes |      3 |      11 922 |       2 981 |       406 | message reached the conversation                          |
|                                                | settings › plugins, toggle one |     yes |      9 |     135 243 |      33 811 |     3 386 | inbox Off → On ("Enable inbox" → "Disable inbox")         |
|                                                | **all three**                  | **yes** | **16** | **181 898** |  **45 475** | **4 086** | **ref survived a re-render** (re-resolved by role + name) |
| Playwright MCP 0.0.86 (YAML tree, `[ref=e12]`) | open a thread                  |     yes |      4 |      39 987 |       9 997 |     1 336 | timeline and composer drawn                               |
|                                                | send a message                 |     yes |      3 |      15 115 |       3 779 |     1 500 | message reached the conversation                          |
|                                                | settings › plugins, toggle one |     yes |      7 |     483 691 |     120 923 |     5 937 | inbox On → Off ("Disable inbox" → "Enable inbox")         |
|                                                | **all three**                  | **yes** | **14** | **538 793** | **134 698** | **8 773** | **ref survived a re-render**                              |
| Chrome DevTools MCP 1.14.0 (flat tree, uids)   | open a thread                  |     yes |      4 |      21 016 |       5 254 |       451 | timeline and composer drawn                               |
|                                                | send a message                 |     yes |      3 |       8 318 |       2 080 |     1 875 | message reached the conversation                          |
|                                                | settings › plugins, toggle one |     yes |      8 |     197 361 |      49 340 |     3 805 | inbox Off → On ("Enable inbox" → "Disable inbox")         |
|                                                | **all three**                  | **yes** | **15** | **226 695** |  **56 674** | **6 131** | **uid survived a re-render**                              |

Same three tasks, **4.5× apart on tokens** (Playwright raw 30 k, Playwright MCP 135 k) at the same success rate and
within 2.2× on time. The step counts are nearly identical — 14 to 16 calls — so the difference is entirely _how much
page a layer hands the model per call_, which is exactly the property of the layer, not of the engine.

### How each layer represents the page

|                         | representation                                                                                                                | element identity                                                                                                                                                                | re-render                                                                                                                                   | settling                                                            | session / auth                                                                                                                            | multi-tab                                 | diffing                          | error recovery                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------- |
| **Playwright raw**      | `ariaSnapshot()` text, whole body (~15 KB for a thread, ~25 KB for the Settings dialog, tree only, no text duplication)       | **role + accessible name** (`getByRole('button', {name})`), or a CSS selector                                                                                                   | re-resolved by the query every call, so a re-render is free — but a name that includes "now" (the thread row's relative time) is not stable | you write it: `waitFor` on text, or poll snapshots at ~24 KB a look | your context; the spike signs in through the login link each run                                                                          | one page per context                      | none                             | your own; a click that matches nothing waits until its timeout (15–30 s)        |
| **agent-browser**       | accessibility tree **with refs**, text included (`@e12`), ~20 KB thread / ~134 KB Settings                                    | **ref from the last snapshot**; a ref whose element was replaced is re-resolved by role + name, and refused when that is ambiguous ("from a document that is no longer loaded") | refs survive re-renders; a navigated document invalidates them with a named error                                                           | the CLI settles on its own (`open`, `wait --text`, `wait --load`)   | its own persistent browser profile; it **could not adopt the `#login=` hash** — the spike signed in through the login page's form instead | sessions, `tab` subcommand                | none (snapshots are always full) | named refusals; `highlight`, `inspect`, `errors`, `console`, `network`, `trace` |
| **Playwright MCP**      | YAML accessibility tree, `- button "x" [ref=e12]`, with the visible text of every node (~24 KB thread / **~480 KB Settings**) | `[ref=e12]` + a human `element` description                                                                                                                                     | refs survive; stale refs fail                                                                                                               | the MCP server waits on its own                                     | isolated per session (`--isolated`), no profile                                                                                           | `browser_tabs`                            | none                             | MCP `isError` with the backend's message                                        |
| **Chrome DevTools MCP** | flat text ARIA tree with uids (`uid=1_12`), smallest of the four (~14 KB thread / ~210 KB Settings)                           | `uid=1_12` only — **no role + name lookup**                                                                                                                                     | uids survive a re-render inside the same document                                                                                           | `wait_for` tool                                                     | its own profile dir (`--isolated` available)                                                                                              | `list_pages` / `new_page` / `select_page` | none                             | structured tool errors; `list_console_messages`, `list_network_requests`        |

Two things this table makes obvious:

1. **Refs are the feature that matters.** All three ref layers did the settings task in 7–9 calls and re-clicked a
   control after a re-render; the role-only layer needed 9 calls and has no way to say "the element I saw". The
   maocode thread sidebar makes the point sharper: the row's accessible name is `"Spike thread now"` and the "now"
   changes — a name-addressed action is unstable where a ref (or a scoped search) is not.
2. **Snapshot size is a design choice, not a vendor property.** Playwright MCP's YAML repeats the visible text of every
   node, so the Settings dialog costs ~480 KB a look; Chrome DevTools' flat tree costs ~210 KB; both read the same page.
   Playwright's `ariaSnapshot` (tree only) is the cheapest and agent-browser's tree-with-text sits in between.

## Recommendation

**Adopt Playwright as the engine; do not adopt any of the four layers — copy their ideas into our own thin layer.**

- Engine: Playwright + Chromium (headless shell), because it is the only one that renders, reads, acts, screenshots and
  enforces an origin allowlist on this worker with no extra daemon. Lightpanda is worth a second look as an _inspection_
  engine later (5.6× less memory on the same DOM); it cannot act yet and offers no guard. agent-browser is not an engine
  choice for a per-thread browser: one daemon per worker, 1.6 GB idle, a shared profile, and no origin policy.
- Layer: build `plugins/browser` as a small Playwright adapter, not an MCP client and not a CLI wrapper, with:
  - an **accessibility snapshot with refs** (`e12`) scoped to the page (or the open dialog), tree-only — the cheapest
    representation measured, ~15 KB and ~4 k tokens for a maocode thread view;
  - **role + name as the primary address and refs as the handle**, with agent-browser's rule that a ref whose element
    was replaced is re-resolved by role + name and refused when ambiguous (this is the safety property the plan asks
    for in "stale refs fail and request a new snapshot");
  - a **snapshot counter per navigation** so a ref from a previous document fails loudly (already in
    [src/browser.ts](src/browser.ts) as `StaleRef`);
  - **explicit settling**: wait on a signal the app owns ("connected", the timeline's log node) rather than a sleep, and
    poll a snapshot only when the page has no such signal — every poll is a paid step;
  - **bounded, diffable output**: cap the snapshot, summarise console and network to counts by origin, and offer a scoped
    snapshot (`selector`) — the 480 KB Settings snapshot is what an unbounded tree costs;
  - **copy from Chrome DevTools MCP**: its uid tree is the smallest of the three, and its `list_console_messages` /
    `list_network_requests` split keeps those out of the page snapshot.

## The plugin shape (prototype)

[src/browser.ts](src/browser.ts) implements the five operations against Playwright, one browser per thread:

```ts
const browser = yield * openThreadBrowser('thread-a') // one Chromium process tree, one profile
yield * browser.open({ url, allowedOrigins: [origin] }) // navigate, with an origin allowlist
const snapshot = yield * browser.snapshot // a11y tree + refs + console + network summary
const png = yield * browser.screenshot // a PNG, not a base64 blob
yield * browser.act({ command: 'click', ref: 'e12' }) // role/name or ref, never a coordinate
yield * browser.close // leaving the Scope takes it with it
```

[browser.test.ts](test/browser.test.ts) proves the parts the plan turns into acceptance criteria: two threads get two
browsers, each closed with its thread (checked under `/proc`, not trusted); a ref from before a navigation is refused
with `StaleRef`; a role click resolves through the accessibility tree; the screenshot is a real PNG.

## Limits (read these before quoting a number)

1. **The box was loaded by other agents' suites**: load average 27–54 across the recorded runs (the engine log records 31,
   the layer log 31). Milliseconds are inflated and noisy — the same Playwright click measured 117, 158 and 176 ms on
   three runs — while bytes and steps are not affected. Re-run on an idle machine before pinning a latency budget.
2. **Tokens are bytes / 4**, not a tokenizer. Images are counted by decoded bytes, which is _not_ how a vision model
   bills them — the screenshot column says what a screenshot costs to carry, not what it costs to look at.
3. **One run per cell.** Single-shot numbers from a shared machine; treat differences under ~20 % as noise.
4. **The origin allowlist is application-level**, not a sandbox: a redirect or a subresource is blocked by request
   interception, a compromised page or the OS is not. The plan's acceptance criteria (deny host files, constrain egress)
   still need an OS-level boundary.
5. **agent-browser could not adopt the `#login=` fragment** (Playwright could), so its sign-in is a form fill; the spike
   reports it as a finding and does not hide it in setup.
6. **The thread list grows during a run** (each send creates a message; a failed open can create a new thread), so the
   spike archives the threads its runs created before measuring again, and prefers the search box for long lists.
7. Lightpanda's CDP has no input surface the generic path can use and no origin filter; its screenshot and DOM come from
   its own renderer, which is not byte-identical to Chromium's.
