# Base controls and the UI font (owner round 40, 2026-12-06)

Owner, 2026-12-06 14:05, on the Invite people dialog (`r40-img1..3`): "these form components are UGLY (maybe our default
components or the theme?)", "this border radius on buttons / select etc looks horribly cheap", "Close button should be a
ghost icon button", "the QR code looks so bad", "maybe a better font?". The problem was the shared kit, not one dialog.

## What was wrong (reproduced on main, `apps/web/artifacts/invite-desktop-01-sheet.png` before this change)

1. **No font shipped.** The preset named `Geist, Inter, …` but the app served neither, so every machine drew its system
   face, and form controls drew the browser's own 13.33 px face (`Name` and its field visibly another size).
2. **The dialog used no kit part.** A bare `input` (platform border and 2 px offset focus ring), a native checkbox in
   the platform blue, a segmented choice built from separate bordered buttons tinted in the accent, a text `Close`.
3. **The QR code was text:** `uqr.renderUnicodeCompact` half-blocks in a 6 px mono `pre`, so modules blurred into each
   other at any zoom and the quiet zone was two modules.
4. **Pills in views:** seven text-holding chips and rails kept `borderRadius: 'full'` (a guard now finds them).

## Round 1, neutral need (Sol, Flash; our version not shown)

Prompt (`ask-rephrased`): a dense developer workbench's base controls — buttons, segmented choice, select, checkbox,
text field, dialog/popover chrome, close button, QR display — and its UI font; name the best products and numbers.

### GPT 6.2 Sol (`codex exec -m gpt-6.2-sol`), verbatim

**SHOWCASE**

Proposed kit specs. Use 1 px warm-neutral borders, around 14% foreground for chrome and stronger where an outline identifies a control. Neutral hover and press add 5% and 10% foreground. Keyboard focus gets a 2 px indigo ring with a 2 px gap. Phone targets are at least 44 × 44 px.

1. **Buttons · Linear, GitHub.** Default 32 px high, 12 px side padding, 13 px/600. Small 28 px, 8 px, 12 px/600. Both use 5 px radii. Primary is indigo with white text and darkens on hover and press. Secondary is outlined. Ghost is transparent at rest. Selected toggles get an indigo tint.

2. **Segmented choice · Figma, Xcode.** 30 px outlined track, 26 px segments, 8 px side padding, 6 px outer and 4 px inner radii. Use 13 px/500 and shared hover/press. Selected gets a raised neutral fill and 600 weight. Arrow keys move selection.

3. **Select · GitHub, VS Code.** 32 px high, 10 px side padding, 5 px radius, 13 px/500, trailing 12 px chevron. Outlined with shared hover/press. Open gets an indigo border. Mark the selected option with a check.

4. **Checkbox · GitHub, VS Code.** 16 px square, 4 px radius, 1 px contrast outline. Place the clickable 13 px/400 label 8 px away. Checked uses indigo fill and a white check. Apply hover/press to the row and the focus ring to the box.

5. **Text field · VS Code, GitHub.** 32 px high, 10 px side padding, 5 px radius, 13 px/400. Left-align the 12 px/600 label 4 px above. Strengthen the border on hover, turn it indigo on focus, and tint selected text’s background indigo.

6. **Dialog and popover · Linear, Raycast.** Dialog 360 px wide with minimum 16 px viewport gutters, 16 px padding, 8 px radius, `0 12px 32px #0003` shadow, 35% black backdrop. Title 15 px/600 left, close right. Popover uses 8 px padding and radius, optional 13 px/600 title, `0 4px 12px #0002` shadow, transparent backdrop.

7. **Close · Linear.** 28 px square, 14 px × glyph, 5 px radius, transparent border and shared states. Accessible name “Close.” Escape dismisses the topmost layer.

8. **QR · Chrome’s page sharing.** Aim for 192 px including a four-module quiet zone. Use whole-pixel modules at least 4 px wide. Render square modules as SVG, black on white in both themes. Put **Copy link** beneath it.

9. **Fonts · Linear, IntelliJ IDEA.** Inter’s tall x-height reads well at 13 px. JetBrains Mono distinguishes `1`, `l`, and `I` in code and IDs. Self-host Latin-subset WOFF2 with system fallbacks. Budget roughly 50 KB for upright variable Inter and 25 KB for regular mono. Preload Inter.

### DeepSeek 4.1 Flash (`opencode run -m opencode/deepseek-v4.1-flash-free`), verbatim

**1. Buttons** — Linear + Figma. Default h 32 (small 24), px 10–12 (small 8), r 6, 1px `#E4E1DB` light / `rgba(255,255,255,.09)` dark. 13/500. Hover +6% bg tint; pressed darken one step + translateY(.5px); primary selected = indigo fill, secondary selected = 1px indigo border, ghost = no border + 6% hover. Focus: `0 0 0 1px` bg + `0 0 0 3px` indigo/30.

**2. Segmented** — Linear + Raycast. Outer h 28–30, r 6, pad 2; thumb r 4, pad-x 8–10, 12–13/500. Selected = raised surface `#fff` + 1px hairline + `0 1px 2px rgba(0,0,0,.06)`; others muted text. Arrow keys move, ring inset.

**3. Select trigger** — h 30–32, px 10, r 6, same border, chevron 12 muted gap 6. Hover border one step darker; open = border indigo + 3px ring. Menu r 8, pad 4, item h 28, shadow `0 8px 24px rgba(0,0,0,.12)`.

**4. Checkbox** — 14–16 box, r 3–4, 1px `#C9C4BC`. Checked = indigo fill, white 2px stroke. Hover border darker. Focus ring. Label 13, gap 8.

**5. Text field** — h 30–32, px 10, r 6, 13. Label above, 12/500 muted, gap 6, left-aligned (Linear/GitHub). Focus = 1px indigo + 3px ring/30. Error = red border, no icon.

**6. Dialog/popover** — Raycast + Linear. Dialog pad 20–24, title 14–15/600; popover pad 12–16, title 13/600. Header = title left, close right, optional 1px hairline, no heavy divider. r 12 dialog / 8 popover. Shadow `0 16px 48px rgba(0,0,0,.16)` + hairline; popover `0 8px 24px .12`. Backdrop `rgba(0,0,0,.25)` light / `.5` dark, blur ≤2px.

**7. Close** — 24–28 square, r 4–6, ghost, × 12–14 stroke 1.5, muted 60%→100% on hover + 6% bg. Inset 8–12 from corner. Focus ring. Always keyboard-reachable, Esc too.

**8. QR in dialog** — 160–200 matrix inside 240–280 dialog. Quiet zone 4 modules minimum, symmetric. Dark mode: dark modules on near-white `#F5F3EF` plate — never invert, readers fail. SVG render (crisp at DPR, no rounding), error correction M, no logo overlap. `qrcode` or `qr-code-styling`.

**9. Fonts** — UI: **Inter** (fallback SF Pro / Geist). Tall x-height, `tnum` + `cv` alternates, holds at 13. Mono: **JetBrains Mono** or Geist Mono, legible 12–13. Self-host as variable woff2, latin subset only: Inter ~40–60 KB subset vs ~300 KB full; mono ~30–40 KB. Preload one file, `font-display: swap`, no 900-weight set.

Nothing else — all good.

## Round 2, with our default (Sol, Flash)

Our proposal: 24 / 28 / 32 heights, 4 / 6 / 8 radii; inverse primary; muted-track segmented with a raised pick; 32 px
field with a 3:1 border and a ring drawn over it; a custom 16 px checkbox; an 8 px dialog with a 28 px ghost ×; an SVG
QR with whole-pixel modules and a 4-module quiet zone on a light plate; Geist + Geist Mono self-hosted, preloaded.

### Sol, verbatim

**SHOWCASE**

1. **Keep heights and radii.** VS Code’s compact toolbars show where 24 px works best. Give every touch target 44 × 44 px, including each segment.
2. **Change press feedback to a fill shift** so 13 px labels stay steady. Vercel’s Geist buttons are the model for an inverse primary and quiet secondary.
3. **Keep.** Apple’s classic iOS segmented control makes the choices read as one group. Use surface contrast to keep selection obvious in dark mode, where the shadow contributes little.
4. **Change touch input text to 16 px** to prevent Safari focus zoom. Follow GitHub Primer’s clear label hierarchy with ≥4.5:1 text contrast. Make the inset ring distinct from the resting border.
5. **Keep.** Adobe Spectrum’s native-input pattern preserves keyboard and form behavior under custom styling. Use the full label row as the target and give the white check ≥3:1 contrast against indigo.
6. **Change the touch close target to 44 × 44 px.** Radix Dialog gets keyboard focus right by moving it inside, containing it, and returning it to the trigger.
7. **Change 190 px to a preferred size.** A version 6 QR needs 196 px at 4 px per module with the quiet zone. Chrome’s QR popup gets the visible URL right.
8. **Change preload to Geist UI by default.** Vercel’s dashboard uses the same pairing as DSH. Preload Mono only where it appears on first paint to limit competing font requests.

### Flash, verbatim

1. **Heights: change default to 28 px for button and segmented; keep 32 for field and select. Radii keep.** 13 px text in a 32 px button reads slack. Linear runs 13/28 rows; Vercel keeps 32 for inputs. 44 px touch over 32 px visual is the correct split (Apple HIG).
2. **Keep inverse primary; change press scale to 0.96 or drop it.** 32 × 0.98 = 0.6 px, invisible motion that still pays for a transform. Linear just darkens on press; Radix scales 0.96. Inverse fill is Vercel Geist's call, and it is right.
3. **Keep.** Muted track plus raised selected is Figma's and iOS's segmented control; bordered accent pills are the generated-UI tell. One fix: 1 px top highlight in dark mode, else the raised segment disappears.
4. **Change focus to a single 1 px accent border swap (Linear).** A 2 px ring at −1 offset over a hairline doubles the edge at 13 px density and reads smudged. Want thicker? Primer's 2 px inset border.
5. **Keep.** That is Radix Themes and Primer exactly. Add the indeterminate dash and a 44 px hit area on phone. Accent only when on, neutral border when off: correct.
6. **Change padding to 24 px (16 stays on phone); give the 28 px close a 44 px hit box.** Radix dialog runs 24 px padding and a 15–16 px title; 14/600 still fits a dense tool. 40% backdrop matches Linear, keep it.
7. **Change fixed 190 px to whole-pixel snap: ceil(190 / modules) × modules, so 37 modules gives 203 px.** Stripe and the `qrcode` libs scale this way. Always-light plate is right; Apple pairing and WhatsApp Web do the same.
8. **Keep the pair, stop preloading mono, set the UI shell to `font-display: optional`.** 23 KB of mono on every boot buys nothing. DSH parity is a real argument. For 13 px code, JetBrains Mono still reads better than Geist Mono.

## Council on the font (Opus, Sol, Flash)

Question: Geist + Geist Mono, Inter + JetBrains Mono, the system stack, or Inter + Geist Mono, for 13 px UI text, with
DSH shipping Geist + Geist Mono (29.4 + 23.1 KB) and a tight page budget.

### Claude Opus 5.5 (`claude -p --model claude-opus-5-5`), verbatim

**SHOWCASE**

1. ✓ **Same look as DSH.** Users already read Geist every day in DSH, so switching between the two products doesn't change how text looks. Same type, same density, same digit widths.
2. ✓ **Smallest download.** 52.5 KB for both fonts. Inter + JetBrains Mono is about 88 KB (+68%), and every byte competes with the 320 KB JS for first-load bandwidth.
3. ✓ **One family.** Geist and Geist Mono share x-height and weight curves, so a mono span inside 13 px UI text needs no size tweak. Geist has tabular figures (`tnum`), and column alignment in logs and lists depends on them.

**Main risk:** ⚠ Geist at 12–13 px renders a bit softer than Inter on low-DPI Windows screens. Check 12 px meta text on a 1080p Windows machine before you commit. A latin-only subset also means CJK, emoji and box-drawing characters in tool logs fall back to system fonts.

**Loading without layout shift:**

1. `<link rel="preload" as="font" type="font/woff2" crossorigin>` for **Geist only**. Mono can load lazily.
2. `font-display: swap`, plus a metric-matched fallback `@font-face` (`local("Arial")` / `local("Menlo")`, `local("Consolas")`) with `size-adjust`, `ascent-override`, `descent-override` and `line-gap-override`. Compute the values with fontaine or capsize. The swap then barely moves anything.
3. Serve fonts with `Cache-Control: immutable` and hashed filenames. Use the `unicode-range` latin subset.

**FEEDBACK NEEDED**

1. Do you have a low-DPI Windows machine for the 12 px check? If it looks too soft, the fallback is (d) Inter + Geist Mono, which costs +19 KB.

### Sol, verbatim

##### SHOWCASE

**Pick (a) Geist + Geist Mono.**

1. DSH users already read this pair daily. The workbench keeps familiar UI and log typography.
2. The two self-hosted variable WOFF2s total **52.5 KB**, the smallest custom pair listed. Two files cover the weight range.
3. When loaded, the same faces give predictable label widths and fixed-width log columns across platforms. That matters when a 390 px screen has little room for wrapping.

**Main risk.** Latin-only coverage can send names and log symbols to fallback fonts, risking uneven alignment in mixed-script output.

**Loading.** Preload Geist with `as="font"`, `type="font/woff2"`, and `crossorigin`. Preload Geist Mono only where logs dominate the first screen. Use `font-display: optional` on both so late downloads leave the fallback in place for that navigation. Calibrate local fallback faces with `size-adjust`, `ascent-override`, `descent-override`, and `line-gap-override`. Metric matching improves the fallback, while avoiding a late swap protects line wraps. Verify font-related layout shift on a throttled cold load.

### Flash, verbatim

1. Same face users already read all day in DSH — zero visual re-learning, one design system across sister products.
2. Cheapest at 52.5 KB (29.4 + 23.1) against ~88 KB for Inter + JetBrains Mono; that is ~36 KB saved off a 320 KB gz budget for identical coverage.
3. Geist drawn for dense UI at 12–13 px: tight caps, low contrast, clear at meta size. Mono holds log columns and aligns numerals.

Main risk: Geist Mono weaker than JetBrains Mono on code disambiguation (0/O, 1/l/I, narrow punctuation) and thinner language coverage — check logs and non-latin fallback before committing.

Load without shift:

- self-host two latin variable woff2, subset, immutable cache, no CDN.
- `<link rel="preload" as="font" type="font/woff2" crossorigin>` both, in `<head>` before CSS.
- `font-display: optional` (preload makes first paint usually win; slow net keeps fallback, no swap flash) rather than `swap`.
- fallback `@font-face` with `ascent-override`/`descent-override`/`line-gap-override`/`size-adjust` tuned per face, so fallback and Geist occupy the same box and the swap is invisible.

Risk guards: spot-check 12 px logs and phone 390 px before locking.

## Decisions

| Element    | Reference taken                                   | notrecode before                              | Decision                                                                                                                         |
| ---------- | ------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Font       | DSH (Geist pair), council 3/3                     | system face, Inter named but never served     | Geist + Geist Mono self-hosted (`apps/web/src/web/fonts`), Geist preloaded, both `font-display: optional` (council 3/3: no swap) |
| Heights    | DSH `--dshx-control-h` 32, Linear, Sol            | buttons md 36, fields 32                      | one 32 px default control (button, field, select trigger, segmented track), 28 small, 24 xs, 44 touch                            |
| Radii      | DSH, Linear                                       | tokens already 3/4/6/8, seven pills in views  | tokens kept and pinned by a test; pills fixed; `control-radius.test.ts` keeps rounds to circles, dots, tracks and small badges   |
| Segmented  | iOS / Figma / DSH (both seats: keep)              | bordered buttons tinted in the accent         | `PanelParts.segmented`: muted track, raised pick (light), active wash (dark)                                                     |
| Text field | GitHub Primer (Sol), Linear (Flash)               | bare input, platform look                     | `panelClasses.input`: `field-edge` border, ring over the border (`outline-offset: -1px`), no halo; unstyled inputs get it too    |
| Checkbox   | DSH's kit (inverse fill), Primer / Radix geometry | native, platform blue                         | the preset draws every native checkbox: 16 px, `field-edge`, `sm` radius, `control-on` fill with its check, a dash when mixed    |
| Dialog     | Linear, Raycast, Radix                            | per-view copies of layer, sheet and head      | `dialogClasses` (`@notrecode/web-plugin/dialog-chrome`): 8 px, 20 px inside (16 phone), title 14/600, palette elevation            |
| Close      | Linear, DSH's dialogs                             | a word `Close` in several dialogs             | `closeButton`: 28 px ghost square with the × glyph, 44 px on touch, `aria-label` Close                                           |
| QR         | Chrome's page share, WhatsApp pairing; both seats | unicode half-blocks in a 6 px `pre`; an `img` | `qrView` + `encodeQr`: SVG mask, whole-pixel modules ≥ 4 near 176 px, 4-module quiet zone, dark on light in both schemes         |
| Press      | Sol and Flash: scale 0.98 is invisible            | `scale(0.98)` on `:active`                    | kept (DESIGN.md "Motion" rule); not this change's call — listed for the lead                                                     |

Not taken: Inter + JetBrains Mono (both round-1 seats' first pick) lost the council to DSH parity and 36 KB; Flash's
24 px dialog padding (kept 20, DSH's density); preloading Geist Mono (two of three seats: it is not on most first frames).
