# Quality session — a 390 px Chromium user in a short window (Q88)

2026-12-01. Host: Linux (`cachyos-x8664-alex`, 6.18.65, x86_64). Commit under test: this branch off `main@origin`
`46f4e9ed2`, plus `apps/web/test/quality-short-viewport.system.test.ts`. Browser: Chromium 1.65.1 headless,
`isMobile` + `hasTouch`, `reducedMotion: reduce`, light unless the row says dark. App: the real Vite dev entry
(`apps/web/src/dev.ts`: kernel, transport, web) on a scratch `MAOCODE_HOME` with `--port 0` and the scripted model
(`[{text:["Done."]},{text:["Again."]}]`), so no provider account and no token spent. `~/.maocode` was never read or
written and the live `mao serve` on :7340 was never contacted.

Reproduce: `MAOCODE_SCREENSHOTS=1 node_modules/.bin/vitest run --project system apps/web/test/quality-short-viewport.system.test.ts`.
Measured lines: [short-viewport.txt](../../apps/web/artifacts/quality-short-viewport/short-viewport.txt). Captures:
[desktop-light](../../apps/web/artifacts/quality-short-viewport/desktop-light.png),
[desktop-dark](../../apps/web/artifacts/quality-short-viewport/desktop-dark.png),
[phone-light](../../apps/web/artifacts/quality-short-viewport/phone-light.png),
[phone-dark](../../apps/web/artifacts/quality-short-viewport/phone-dark.png),
[phone-short](../../apps/web/artifacts/quality-short-viewport/phone-short.png).

The session: a first message, an existing thread reopened over a new one, then `page.setViewportSize` from 390 × 844 to
390 × 480 and back, exercising composer focus, internal scroll, menu dismissal, Back and resume after the resize, and
the same round trip with keys only.

## Blocker

None: the app loads, answers a turn and keeps the field usable at 390 × 480.

## Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | Boot at 390 × 844, then `setViewportSize(390, 480)` — the width never changes | `[data-wb-root][data-phone]` 0, `#sidebar` 0, `#open-sidebar` 1, `[data-sidebar]` flip none; the page draws the wide two-column dock layout inside 390 px (`phone-short.png`: the thread panel cut at `A th…`, the composer off-screen right) | Half the height is a smaller phone, not a desktop squeezed into a phone column | major | open — `packages/docklayout/src/ui/update.ts` |

Cause and the smallest fix. The layout's viewport subscription is
`Subscription.make('docklayout-viewport', mediaChanges(phoneQuery)…)` next to
`Stream.fromEventListener(window, 'resize').pipe(Stream.map(() => wrap(LayoutMessage.ChangedViewport({ phone: model.phone }))))`
(`packages/docklayout/src/ui/update.ts`, the `docklayout-viewport` entry). The `resize` arm closes over the model the
subscription was built with — the boot model, whose `phone` is the initial `false` — so a resize that does not cross
`(max-width: 767px)` (a height-only change at 390 px) writes `phone: false` and no media-query change follows to correct
it. Read the query when the event arrives (`phone: globalThis.matchMedia(phoneQuery).matches`) or drop the resize arm and
keep only the media-query change. Failing-first test: the skipped case in
`apps/web/test/quality-short-viewport.system.test.ts`, `keeps the phone drawer and the page keys after a resize that
stays inside 390 px` — it un-skips with the fix.

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 2 | After fault 1, click `#open-sidebar` and press Escape twice, then `Control+K` | `[data-sidebar] = open`, `#sidebar` 0, focus `#open-sidebar` then `#new-thread`, `#palette-input` 0; a document-level keydown listener did see `Escape` and `Control,k` | The drawer closes and the palette opens | medium | same cause: the snapshot names no drawer overlay, so no Escape or ⌘K binding matches — it is a symptom of fault 1, not a second bug |
| 3 | Type a draft, then Back and Forward at 390 × 844 | draft in the field before Back, `inputValue() = ''` after Forward | The text the person typed is still there when the thread comes back | low | open — unverified whether a page-level draft is meant to persist across a history step (a server draft exists only for a shared thread) |

## Checked and NOT a problem (with the measurement)

1. **The composer stays inside, at every height and by both routes.** `390×480: composer top 222 bottom 414 height 192 of
   480 (focused true)`; back at `390×844 again: composer top 373 bottom 711 height 338 of 844`; the same numbers with
   keys only (`Tab` to the field, then both resizes): `top 222 bottom 414 of 480`, `top 373 bottom 711 of 844`; after
   Back and Forward: `top 571 bottom 711 height 140 of 844`. Focus is in the field at every one of those measurements.
2. **No sideways pan** at 390 × 480 or 390 × 844: `documentElement.scrollWidth − clientWidth = 0` at each step,
   including after Back and Forward.
3. **The timeline keeps its own scroller** at 390 × 480: `#messages` `clientHeight 1041`, box `bottom 153` — above the
   composer, which starts at 222.
4. **A window that boots at 390 × 480 is healthy**: `[data-wb-root][data-phone]` 1, `#sidebar` 1, composer `top 250
   bottom 294 height 44 of 480 (focused true)`, pan 0. The fault above needs a resize; loading short works.
5. **No page errors** in any of the six pages of the session (`pageerror` and console `error` are both empty).
6. **The probe is not a no-op**: with `textarea[aria-label="Message"]{position:fixed;top:2000px}` injected and the field
   focused, it reads `top 2000 bottom 2044 of 844` and reports the composer outside the viewport.

## Unverified

- A real phone's software keyboard and safe areas: emulation reports `env(safe-area-inset-bottom) = 0px`, so the
  composer's behaviour with an IME row raised is unproven. 390 × 480 is not that height either — it is a window.
- Hardware Back (`Alt+←` and the browser's own button both work here) and Android's back gesture.
- Escape-while-the-drawer-is-open *before* any resize: every press in this session happened after the resize, so the
  binding cannot be called healthy or broken from this run.

## Cleanup proof

Every page and the dev process belonged to one `openSession` scope: the scope closed the six pages, Chromium and the dev
child, and its scratch directory (`/tmp/maocode-web-*`) is removed on close. No process naming a `maocode-web-` home of
this worktree is left (`ps -eo pid,command | grep maocode-web-` names only a `gq85-panel-palette` child from another
worktree, which this session did not start and did not stop). No pairing, no external model, no :7340.
