**Screen A scores**

| Layout | Density | Type | States | Polish |
| ------ | ------: | ---: | -----: | -----: |
| 7      |       7 |    7 |      6 |      6 |

**Overall: 7/10** — GitHub’s suggested-change reference sets a ~9/10 clarity bar.

**Top fixes, ranked**

1. **Applied state, Review item (a4):** after applying, immediately collapse the item to one row: “✓ Applied · View in Archived.” Remove the lingering checkbox, diff, and Apply/Skip controls from applied items.
2. **Selection state, Review group header:** when any item is selected, make “Apply all N” visibly quieter than the sticky “Apply N selected.” The bottom bar should be the only primary action.
3. **Phone sticky selection bar (a2):** it overlays the next item. Add bottom inset/scroll padding so the list can clear the bar; keep the bar small-radius, not pill-like.
4. **Phone touch targets:** enlarge item “Apply”/“Skip,” group “Skip all”/“Apply all,” checkboxes, and Archived “Unarchive” to at least 44 px hit areas.
5. **Tab row and metadata truncation (a2):** “Suggest clean-up” crowds the tabs and reads pill-like; make it a quiet non-pill action while keeping it on the tab row. Replace truncated statuses (“Same text as a…”, “Sa…”) with a short full label or wrap.

**Ship as is?** No. The structure is close, but applied-state folding, phone overlay/touch targets, and truncated status labels should be fixed first. Archived search/restore is otherwise clear and credible.
