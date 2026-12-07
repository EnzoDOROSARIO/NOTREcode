| Criterion                |                             Score |
| ------------------------ | --------------------------------: |
| Layout                   |                              8/10 |
| Density                  |                              7/10 |
| Type                     |                              8/10 |
| States                   |                              8/10 |
| Polish                   |                              7/10 |
| **Overall vs reference** | **8/10** (GitHub reference: 9/10) |

Screen A is clear and close to ship: the review/apply/archive model reads well, counts and selection states are mostly handled, and the archived-restore path is visible. It still loses points against the reference because the diff is less scannable and the phone sticky bar risks covering content.

**Fixes, ranked**

1. **Review diff block, a1/a2/a4:** make red/green rows a true full-width table with fixed +/- gutter; move “to Archived” / “kept as the new note” out of the text line into a stable metadata row. On 390 px those right labels crowd the note text.
2. **Phone selection bar, a2:** add bottom scroll padding so the sticky “N selected / Clear / Apply” bar never covers the last item’s Apply/Skip, and verify all phone buttons are 44 px tall.
3. **Post-apply status, a1:** attach “Applied 1 change · View in Archived” to the card header or use a toast with a persistent link; make “1 done” expandable so the applied item can be inspected.
4. **Archived tab, a3:** drop the redundant adjacent “Search” button or turn it into an icon; strengthen metadata hierarchy—original note, archive reason, archived time—so Restore is the clear primary action.
5. **Copy/polish:** unify action labels and capitalization (“Apply all 2,” “Apply 1 selected,” “View in Archived”); reduce badge-like emphasis on right-side micro-labels.

**Ship as is?** No. It is near-ship, but I would fix items 1–2 first; items 3–5 are follow-ups.
