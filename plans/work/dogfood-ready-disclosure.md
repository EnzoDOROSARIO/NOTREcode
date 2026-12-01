# Dogfood: the Ready panel's row-to-reasons disclosure

Dogfood session on the scratch instance, 2026-12-01 (work order QQ90). Task: "in `plugins/backlog/src/ui/ready.ts` give
each Ready row button `aria-controls=\"backlog-ready-detail-<id>\"` and its detail div the matching `id`; write
`plugins/backlog/test/ready-disclosure.effect.test.ts` first and see it fail."

The 44 px part was already on main (`styles.row`, `plugins/backlog/src/ui/ready.ts:76-83`). The gap was the disclosure:
the row button set `aria-expanded` and named no region, so "expanded" reached a screen reader with nothing to read and a
keyboard or pointer-free person could not jump to the reasons.

## 1. Attempts

1. **Fixture proof (done).** The executor wrote `plugins/backlog/test/ready-disclosure.effect.test.ts` first and ran it on
   unchanged code: `node_modules/.bin/vitest run plugins/backlog/test/ready-disclosure.effect.test.ts` failed as an
   assertion, not a setup error, on the first `toHaveAttribute('aria-controls', 'backlog-ready-detail-aaaa')` — the
   attribute was absent and the detail div carried no `id`. The fix (`.attr('id', …)` on `detail`, `.attr('aria-controls',
   …)` on the row button) turns the same command green, 1 passed, and `ready-ui.effect.test.ts` stays 7 passed.
2. **Agent run (not performed).** The order's dogfood hands the task to maocode's own agent. The scratch instance runs
   `MAOCODE_SCRIPTED_MODEL`, which replies canned text and issues no edit, and a real model run spends tokens, which the
   fleet rules keep off by default; `plugins enable backlog` and `backlog create` on the scripted home prove the CLI side
   but cannot prove an agent path. Reported here rather than claimed: the fixture proof above is the executor's, not an
   agent's, and no attempt count for an agent exists because no agent ran.
3. **Running-app measurement (done).** One scratch `up` (scripted model, sealed `HOME`), `plugins enable backlog`, three
   items (`b:azv1` high, `b:wctr` low, `b:x7j4` medium), then a layout saved under device `web-q90` whose main group holds
   one `backlog.ready` panel, and a Playwright context that pre-sets `localStorage['maocode.device'] = 'web-q90'` so the
   shell loads that layout. One `down` at the end; 0 processes remained.

## 2. Measured on the running app

Same fixture at both viewports (390×844 touch and 1280×800), values identical:

| Cell                               | 390×844  | 1280×800 |
| ---------------------------------- | -------- | -------- |
| rows drawn                         | 3        | 3        |
| row height, closed                 | 73 px    | 73 px    |
| row height, open                   | 73 px    | 73 px    |
| detail region height, open         | 37.8 px  | 37.8 px  |
| open regions on the page           | 1        | 1        |
| `document.activeElement` after tap | the row  | the row  |

So `minHeight: '44px'` is a floor and not the drawn height: three lines of text (id · status · priority, title, why) make
the closed row 73 px at 390 px. `aria-controls` is `backlog-ready-detail-azv1` before and after the tap, the region with
that `id` exists only while open, and clicking the second row closes the first (first `aria-expanded` back to `false`,
one `[data-ready-open]` left).

Screenshots: `/tmp/q90-evidence/ready-phone.png` and `ready-desktop.png` (Playwright, light scheme, reduced motion). They
are **not committed**: `Own:` carries no artifacts path, so this file is the record and the shots are re-shootable from
the fixture above.

## 3. Capture limits

1. `shot` cannot open a dock panel. It takes clicks, selectors and roles but no panel step, and `docklayout.set` needs the
   browser's own device id, so the panel was reached by saving a layout under a device id the context pre-sets before load.
   A `shot --panel <kind>` step (save the layout, then shoot) would make this a one-command cell instead of a hand-built
   one; the skill calls the manual pane resize a named gap for the same reason.
2. Focus is asserted as "the focused element is still the row", not observed with a real screen reader: no VoiceOver or
   NVDA announcement was captured, and IME/finger hit testing on a physical phone is out of a Chromium emulation's reach.
3. The row's 73 px is this fixture's text; a longer title wraps further. Nothing here bounds the height.
