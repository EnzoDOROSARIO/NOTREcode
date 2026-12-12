# How tight should a thread's timeline sit between tool lines, replies and turns? (2026-12-11)

Owner, 2026-12-11: the timeline has too much space between "Ran N commands", a reply and the next "Ran N commands";
dshfiles' reads cleaner ("Message from another agent", "Worked for 2s", smaller and closer). `replicate-best`, against
dshfiles' chat (`plugins/@dshfiles/chat/src/native/chat/ChatView.module.css`).

## Measurements

| Element                                   | dshfiles                                   | notrecode before                       | notrecode after                    |
| ----------------------------------------- | ------------------------------------------ | -------------------------------------- | ---------------------------------- |
| Gap between flow items (default)          | 4 px (`--dsh-chat-flow-gap`)               | 16 px (`timeline` gap 2)               | 12 px (gap 1.5)                    |
| Around an assistant reply                 | 12 px                                      | 16 px                                  | 12 px                              |
| Above a person's message (new turn)       | 28 px (24 px under the bubble to "Worked") | 16 px                                  | 28 px                              |
| Tool / thought rows                       | 24 px lines, 2 px apart                    | 24 px lines, 2 px apart (−14 px pull)  | unchanged pitch (−10 px pull)      |
| An earlier reply's hover-only actions row | takes no height, hangs at the row's end    | 24–28 px blank row + 4 px, every reply | no height on a wide pointer screen |
| Same row on touch / phone                 | visible                                    | visible                                | visible, 44 px targets (unchanged) |
| Live "Working for" line                   | 12 px muted, 22 px line                    | 13 px (`sm`)                           | 12 px (`xs`)                       |

Reply → next tool line at 1280 px measured on the scratch screenshots: about 72 px before (a reply whose actions row was
hidden), about 35 px after (line pitch), as dshfiles'.

## Not taken

1. dshfiles' 4 px default between non-reply items: our timeline mixes chips, receipts and cards that need more air than
   its rows; 12 px is the reply gap dshfiles uses where prose meets rows.
2. Burst grouping ("Ran N commands" flicker) is out of scope here: it is being redesigned separately.

Evidence: `apps/web/artifacts/timeline-spacing/{desktop,phone}-0{1-before,2-after}.png` (scratch instance, scripted
model, the turn's fold opened).
