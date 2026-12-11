# Visual council seat — round 2: a flatter UI (one container level, small corners)

Read-only seat. Judge what you see. No edits, no builds, no tests.

The owner's complaint about the product under review: "so many cards in cards (the Ask card: a bordered card holding a
bordered question box holding bordered option cards and a bordered textarea) and that border radius really looks
cheap; get rid of it everywhere; we need a proper-looking UI". The change: corners cut to 2 px badges, 3 px rows,
4 px controls, 6 px popovers at most; lists and sections lose their frames (rows between hairlines instead of boxes);
the Ask card is one surface whose options are plain radio rows; context sections are divided by hairlines; the open
thread in the sidebar is a filled row instead of an outlined box. Score the current pixels, not a diff.

Round 1 scored this at a 7.75 median (bar 8). This round changes only what round 1's seats named: the Ask row no longer
repeats the question (the card carries it), the typed answer is one small 4 px field inside the card's padding with no
full-width dividers or resize handle, Answer is a quiet outline until something is picked and the inverse primary
after, option rows are tighter (12 px descriptions), the UI kit index is one-line rows with a hairline and a right
count instead of floating two-line entries, its index sidebar sits on the page ground, Workstreams uses one hairline
weight between groups and rows, segmented toggles are plain segments with the pick filled (no track), and the
captures no longer include the viewer's rounded frame. The duplicate "Working for Ns" line and the phone's floating
turn-filter bar belong to another change in progress: list them as outside.

The images are attached in this exact order. Use the numbers.

| #   | File                     | What it is                                                                                                                                                                                   |
| --- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `pair1-a.png`            | REFERENCE A (not ours): DSH (DeepSeek Harness), its "Start thread" dialog with a workspace picker open — choices as plain rows inside one surface, an inverse-filled primary button.         |
| 2   | `pair1-b.png`            | OURS S1: the agent's question in a thread at 1280 px, light — one bordered card, three radio rows with a description each, a small "Or type your own answer" field, Skip and a quiet Answer (nothing picked yet).     |
| 3   | `pair2-a.png`            | OURS S2: the Workstreams list at 1280 px, light — grouped rows between hairlines, no frame around the list.                                                                                   |
| 4   | `pair2-b.png`            | REFERENCE B (not ours): DSH's Capabilities page — a table of rows between hairlines, small chips, no cards.                                                                                   |
| 5   | `pair3-a.png`            | REFERENCE C (not ours): DSH's jj panel, a narrow sidebar panel — dense rows, tiny bordered chips, no boxes.                                                                                   |
| 6   | `pair3-b.png`            | OURS S3: the UI kit overview at 1280 px, light — an index sidebar and the components listed as one-line rows with a hairline and a muted count, two columns, no tiles.                                                    |
| 7   | `ours-thread-dark-1280.png` | OURS S4: the whole thread screen at 1280 px, dark — sidebar with the open thread filled, the question card, the context column divided by hairlines, the composer.                      |
| 8   | `ours-ask-390.png`       | OURS S5: the same question card on a 390 px phone, light, scrolled to the card's lower half.                                                                                                  |
| 9   | `ours-work-390.png`      | OURS S6: the Workstreams list on a 390 px phone, light.                                                                                                                                      |

For each pair (1–2, 3–4, 5–6), score each side /10 on layout, density, type, states and polish, with an overall per
side. Then score S4, S5 and S6 on their own (overall /10). For every OURS image, name the three biggest remaining gaps
and exactly what to copy from the references to close them (concrete: px, token role, where). Say which side of each
pair you would ship. List separately anything you see that lies outside this change (problems that were there before
or belong to other parts of the screen).

End with one line exactly `MEDIAN <n>`: the median of your overall scores for OURS S1–S6.
