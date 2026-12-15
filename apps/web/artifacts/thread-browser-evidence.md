# The thread browser panel, proved on the running app

Work order NN5. Claim: the **existing** Thread browser panel (`browserPanelUi`, `LoadFrame` in
`plugins/agent-browser/src/{ui-metadata.ts,ui/browser-panel.ts}`) draws, for the thread it belongs to, the frame a real
browser captured — at a desk and on a phone, in light and in dark. The panel's code is unchanged by this proof.

Proof: `plugins/agent-browser/test/thread-browser-panel.system.test.ts`

```
TMPDIR=<roomy dir> NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run plugins/agent-browser/test/thread-browser-panel.system.test.ts
```

The heavy test boots one scripted dev session on a scratch home with `agent-browser` enabled, then for each of the four
cells: creates a thread through the app's door (`threads.create`), navigates that thread's browser to the plugin's own
fixture served on `127.0.0.1` (`browser.navigate`), opens one instance of the panel kind with that thread's params through
the page's typed `page.layout.open` action, waits for `#browser-panel[data-browser-state="live"]`, reads the frame, and
closes with the panel's own two presses.

## The four cells this run compared

Captured 2026-12-02 on this Linux host; the port in the URL is ephemeral and changes every run.

| Cell            | Viewport       | Theme | Panel | Thread              | Frame URL                  | Frame natural size | Frame drawn width | Panel text color     | Page width before → after |
| --------------- | -------------- | ----- | ----- | ------------------- | -------------------------- | ------------------ | ----------------- | -------------------- | ------------------------- |
| `desktop-light` | 1280×800       | light | live  | the thread's own id | `http://127.0.0.1:<port>/` | 1280×800           | 928 px            | `rgb(23, 23, 23)`    | 1280 → 1304               |
| `desktop-dark`  | 1280×800       | dark  | live  | the thread's own id | `http://127.0.0.1:<port>/` | 1280×800           | 928 px            | `rgb(237, 237, 237)` | 1280 → 1304               |
| `phone-light`   | 390×844, touch | light | live  | the thread's own id | `http://127.0.0.1:<port>/` | 1280×800           | 392 px            | `rgb(23, 23, 23)`    | 390 → 390                 |
| `phone-dark`    | 390×844, touch | dark  | live  | the thread's own id | `http://127.0.0.1:<port>/` | 1280×800           | 392 px            | `rgb(237, 237, 237)` | 390 → 390                 |

Comparison metadata the test asserts, not just records:

- **The theme reached the panel.** A light cell and its dark sibling never render the same panel text color
  (`rgb(23, 23, 23)` against `rgb(237, 237, 237)`). The panel's own box is transparent, so its text color is what says
  which theme it was drawn in.
- **Two layouts, not one picture scaled.** The phone draws the frame at 392 px and the desk at 928 px, from the same
  1280×800 capture, so the pair below is two real viewports.
- **The frame is a capture, not a placeholder.** The img's `src` is a `data:image/png;base64,iVBORw0KGgo…` URL (a decode to
  the PNG signature), the browser reports a positive `naturalWidth`/`naturalHeight` (1280×800, the sidecar's own
  viewport), and the panel names the thread id whose browser it shows.
- **A phone does not scroll sideways.** At 390 px the page is 390 wide before and after the frame is drawn.

## The committed pair

The matched light cells, one per width: `thread-browser-desktop.png` (1280×800) and `thread-browser-phone.png`
(390×844, touch). They are the pair `plugins/agent-browser/features.json` names for the `browser-panel` feature.

Regenerating them rewrites both by well under a percent of their pixels: the panel prints the page's URL, and the
fixture server binds an ephemeral loopback port, so the port's digits differ every run.

## What the close leaves

After the panel's own Close, then Close the browser: `data-browser-state="closed"`, the thread still named, no
`[data-browser-frame]` at all and no refresh control (nothing on the closed panel would capture again). The sidecar
process this session started — found as a child of the session's own dev process, with its profile directory from its
command line — is gone from `ps`, and that profile directory no longer exists. So no Chromium and no profile outlive the
panel. A later `browser.snapshot` would open a _new_ browser (that is what navigate does), so the test never calls one: it
pins the panel's refusal, which is what a person sees.

## Observed, not fixed (the panel is out of this order's scope)

Opening this panel on a 1280 px desktop widens the page from 1280 to 1304 px: 24 px of horizontal overflow that a desk
can scroll into. The phone is clean (390 → 390). The panel's `width: 100%` image plus its border accounts for 2 px of it.
Recorded here as a finding for the plugin's owner rather than patched by a proof-only change.

## Not proven here

- A browser on a remote host: this is loopback on the same machine (`127.0.0.1` only, so `browser.navigate` has no
  off-host decision to hand to a person).
- Real-phone touch input: the phone cells are a 390×844 touch viewport in the test's own browser, not hardware.
- The sidecar's isolation: no OS sandbox, egress or portal grant is exercised, which the plugin's plan still owes.
- The palette row alone opens this kind without a thread, which draws the panel's own unattached state; the thread-bound
  panel is opened through `page.layout.open` with the thread's params.
