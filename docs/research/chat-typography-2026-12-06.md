# Chat reply typography against DSH (r49, 2026-12-06)

Owner: chat text in NOTREcode "looks a bit weird" next to the DSH GUI. The DSH GUI needs a login, so the reference values
come from DSH's own CSS: the installed client packages under the harness checkout (`dsh-client-ui-chat`
`AssistantMarkdown.module.css`, the built `dsh-web-frontend` stylesheet's `._markdown_*` rules, `dsh-client-ui-theme`
`--dsw-font-markdown-*` tokens) and the owner's overrides in `~/dev/dshfiles` (`plugins/@dshfiles/chat/src/native/chat/
AssistantMarkdown.module.css`, `plugins/@dshfiles/ui-styles/src/transcript.css`, `fonts.css`), which is what his DSH draws.

Round-1 seat answers (neutral prompt): [r49-seat-answers-2026-12-06.md](r49-seat-answers-2026-12-06.md#3-chat-markdown-typography).

## Measured (same reply, 1280 × 800, computed styles in Chromium)

notrecode before and after are `getComputedStyle` on the running app (scratch instance, scripted reply); DSH is the value its
CSS resolves to at the default 14 px content size.

| Element                       | notrecode main                      | DSH + dshfiles                                       | notrecode after                          |
| ----------------------------- | ----------------------------------- | ---------------------------------------------------- | ---------------------------------------- |
| Body font                     | Geist 14 px / 22.4 px (1.6)         | Geist 14 px / 1.62 (22.7 px)                         | unchanged (0.3 px apart)                 |
| Body on a phone               | 14 px                               | 15 px (`--dshx-density-text-prose`)                  | 15 px (`max(web.fontSize, 15px)`)        |
| Paragraph / list gap          | 12 px                               | 12 px                                                | unchanged                                |
| Bold (`**Change:**`)          | 700 (browser default)               | 600                                                  | 600                                      |
| Heading h3+ (`### Verified`)  | 14 px 600, 12 px above, 12 px below | 14 px / 22 px 600, 24 px above, 8 px below           | 14 px 600, 24 px above, 8 px below       |
| Heading h1 / h2               | h1 1.2 em, h2 = body size           | 17 px / 16 px, 600                                   | h1 and h2 1.2 em (16.8 px), 600          |
| List indent                   | 22 px                               | 1.25 em (17.5 px)                                    | 17.5 px                                  |
| Between list items            | 2 px                                | 4 px                                                 | 4 px                                     |
| List markers                  | text colour                         | `--dsw-alias-label-secondary` (muted)                | `fg-muted`                               |
| Inline code size              | 0.86 em (12.04 px)                  | max(12 px, 0.9 em) (12.6 px)                         | 0.9 em (12.6 px)                         |
| Inline code padding / radius  | 1 px 5 px / 3 px                    | 0 0.3 em (3.8 px) / 4 px, no border                  | 0 4 px (the 4 px step) / 4 px, no border |
| Inline code across a line end | cut, open edges                     | `box-decoration-break: clone`                        | clone                                    |
| Link                          | accent, 400, solid underline, 2 px  | accent, 500, no underline; dotted underline on hover | accent, 500, none; dotted on hover       |

The "weird" read came from three of these together: 700 bold lead-ins next to 400 text (heavier than DSH's 600), headings
glued to their list (12 px above, 12 px below, no grouping), and underlined links plus 2 px list items making the reply
look busier than DSH's.

The `code` font-size token moved from 0.86 em to 0.9 em, so every inline code chip that uses it (settings, plugin pages,
agents, revision chips) follows the same step: one system.

Left as is: DSH's 1.62 line height against our 1.6 (0.3 px), h2's 16 px (we keep two heading steps), DSH's h4–h6 muted
colour (agents rarely write them), DSH's 12 px floor on code (our body is never under 14 px, so 0.9 em is 12.6 px).

## Proof

1. `apps/web/test/chat-typography.system.test.ts` sends the reply on the real app and reads the computed styles: red on
   main (`strong: '700'` first), green after.
2. Captures: [typography-sheet-1280.png](../../apps/web/artifacts/r49-comments/typography-sheet-1280.png),
   [typography-sheet-390.png](../../apps/web/artifacts/r49-comments/typography-sheet-390.png) (main | after | the same
   reply drawn with DSH's CSS values in the same browser and fonts).

## Visual council

Blind pairs: ours against the DSH-CSS render, sides shuffled each round. Our side, desktop / phone:

| Round | Sol       | Opus      | Note                                                                                 |
| ----- | --------- | --------- | ------------------------------------------------------------------------------------ |
| 1     | 8.1 / 8.4 | 7.6 / 7.4 | the reference's mono font had not loaded (it fell back to a serif mono): re-rendered |
| 2     | 8.3 / 8.1 | 7.5 / 6.4 | Opus read the fallback mono on the wrong side; fixed the reference render            |
| 3     | 8.2 / 8.1 | 7.4 / 7.4 | Opus: "a tie, ship either"; the DSH render scored 7.0 / 7.4 itself                   |

Median of the two image seats: 7.8 desktop, 7.75 phone, at parity with DSH's own CSS, which was the ask. What the seats
still name is shared by both sides (an orphan word at 1280, a long chip wrapping on a phone), so it is not a gap against
DSH.
