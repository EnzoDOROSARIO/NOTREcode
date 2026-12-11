I map the attached order as `a-1280` = light expanded desktop list, `b-1280` = dark detail panel, `a-390` = wide terminal list, `b-390` = phone list.

## Pair 1 — desktop, helper list with one opened

| Side | Layout | Density | Type | States | Polish | Overall |
|---|---:|---:|---:|---:|---:|---:|
| `a-1280.png` | 9 | 9 | 9 | 9 | 9 | **9** |
| `b-1280.png` | 4 | 6 | 5 | 3 | 5 | **5** |

- `a-1280.png` works well: summary counts, grouped `Failed / Running / Succeeded`, red/blue/green status accents, failure reason, result summary, and a clear spinner on the current running step. The expanded steps are readable without losing the list context.
- `b-1280.png` is a single-agent detail panel rather than a scannable helper list: no failed/finished/running summary, current step is ambiguous, the code block is clipped/low-contrast, and the live state is mostly “Generating…” at the bottom.
- `b-1280.png` should copy from `a-1280.png`: a status-summary header, grouped status sections, explicit `Failed / Running / Succeeded` labels, timestamps, a failure/result subline, and a visually obvious current-step spinner. Keep code blocks scrollable and raise touch/control sizes.
- Ship `a-1280.png` for this need: it makes subagent state, current activity, and outcome legible in one scan.

## Pair 2 — helper row in list / phone

| Side | Layout | Density | Type | States | Polish | Overall |
|---|---:|---:|---:|---:|---:|---:|
| `a-390.png` | 8 | 8 | 8 | 7 | 8 | **8** |
| `b-390.png` | 9 | 8 | 9 | 9 | 9 | **9** |

- `a-390.png` has strong terminal alignment, summary counts, a visible current activity for working rows, and useful completed outcomes. But it does not demonstrate a failed state, and its keyboard-oriented rows do not prove phone touch targets.
- `b-390.png` fits 390 px well: all three states are present, the failed reason and running current step are visible in-row, the succeeded result is summarized, and the light UI keeps thin borders and quiet density.
- `a-390.png` should copy from `b-390.png`: explicit failed state with red accent and reason, consistent `Failed / Running / Succeeded` labels, row-level outcome/current-step sublines, and clear 44 px tap affordances. Keep the terminal’s useful horizontal alignment and shortcut hints.
- Ship `b-390.png` for this need: it demonstrates the required phone-width layout with complete status and current-step legibility.

## Outside this need, apart

- `b-1280.png`: raw code preview, file paths, “Add Context,” and planning prose are beyond the subagent list/step/result need.
- `a-390.png`: new-session composer, keyboard shortcut footer, and “Needs input” reply state are adjacent session-management features, not core subagent inspection.
- `a-1280.png` / `b-390.png`: tags like `links`, `tests`, `lint` and the “Show its call” link are auxiliary metadata/actions; helpful, but not required.

SCORE a-1280.png 9  
SCORE b-1280.png 5  
SCORE a-390.png 8  
SCORE b-390.png 9  
MEDIAN 8.5