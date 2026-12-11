**Pair 1 — desktop, helper opened to steps**

| Side | Layout | Density | Type | States | Polish | Overall |
|---|---:|---:|---:|---:|---:|---:|
| `a-1280.png` dark | 6 | 7 | 7 | 4 | 6 | **6** |
| `b-1280.png` light | 8 | 7 | 8 | 8 | 8 | **8** |

`a-1280` should copy `b-1280`’s explicit status summary (`1 subagent · 1 succeeded`), per-step check/spinner/error glyph, row-end duration, and labeled result row. Put `Generating...` on the active step, not only at the bottom. Keep the richer multi-step thought/code detail, but constrain line length and make status hierarchy stronger.

Ship `b-1280`: the finished/succeeded state and result are legible at a glance; `a-1280` has more detail but weak step-state signaling.

Outside this need: `a-1280`’s “Add Context” composer; `b-1280`’s “Show its call” raw-call affordance and duplicated duration/output.

**Pair 2 — helper row in a list / phone**

| Side | Layout | Density | Type | States | Polish | Overall |
|---|---:|---:|---:|---:|---:|---:|
| `a-390.png` phone light | 7 | 7 | 8 | 7 | 7 | **7** |
| `b-390.png` terminal list | 9 | 9 | 8 | 9 | 9 | **9** |

`a-390` should copy `b-390`’s state-grouped list structure: count line, `Needs input / Working / Completed` sections, row anatomy of name + current action/result + duration, and clear current-row/status glyphs. At 390 px, enlarge chevrons and buttons to ≥44 px and reduce repeated command/output.

Ship `b-390`’s grouped-list hierarchy, ported to 390 px with 44 px touch targets; `a-390` fits the phone but is still a single expanded card, not a list of helpers.

Neither side shows a failed state; `b-390`’s section pattern is the better basis for extending to failed. Outside this need: `b-390`’s keyboard-shortcut footer and new-session prompt; `a-390`’s “Answered on…” model/remote metadata.

SCORE a-1280.png 6  
SCORE b-1280.png 8  
SCORE a-390.png 7  
SCORE b-390.png 9  
MEDIAN 7.5