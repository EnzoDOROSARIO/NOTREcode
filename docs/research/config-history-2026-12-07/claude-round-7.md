OUGABOUGA

**SHOWCASE**

A. Scores for screen A, based on the screenshots only

1. Layout **8**: one fixed right column holds Revert, "Reverted 13:03:08" and "Now 500". Line two does not wrap. Before and after values are easy to scan.
2. Density **8**: desktop rows use three lines with no waste. There is a dead gap of about 40 px between the app's divider and "Filter by setting key".
3. Type **7.5**: monospace keys, quiet layer text and the italic "not set" all work. The word "person" in "person web-dev" adds noise.
4. States **8**: you can see reverted, already-reverted, moved-on ("Now 500") and filtered rows. The status line shows. I can't see the empty state or the layer-filter state in these images.
5. Polish **7.5**: radii, borders and the tint on the selected chip fit the scale. On phone, row 1 breaks the three-line rhythm.

**Overall: A 8/10.** References: b1 6.5, b2 7. Screen A carries more information per row than either reference, and it stays calm.

B. Fixes, ranked by impact

1. Phone (a2), row 1: "reverted" drops onto its own line, so the row has 4 lines. The round 7 fix said the verb sits on line one. Keep the verb on line one with `white-space: nowrap`. Let the key shrink and cut the key's middle (`backlog.…Minutes`) before the verb wraps.
2. Phone (a2): the status line "✓ Reverted … (installation)" is missing, but desktop (a1) shows it right after the same revert. Check that it renders at 390 px.
3. Gap above the filter, in page layout: remove the empty band of about 40 px between the app divider and the key filter. Desktop: the filter input is about 32 px tall and Search settings is about 36 px. Make them match.
4. Who: drop the "person" prefix, or swap it for a small actor icon (person, agent, import). Then "13:03:08 · web-dev" reads cleaner.
5. Row 1, reverting a revert: the Revert button looks the same as on normal rows. Consider labelling it "Redo", or keep Revert but make the status line say "Restored 45".

C. Ship: yes, after fix 1 (a small CSS change). Fixes 2–5 can follow.

**FEEDBACK NEEDED**

1. Is the missing status line on phone (B2) a capture-timing artefact or a real bug? The screenshot can't tell me which.
2. For reverting a revert (B5): keep the label "Revert", or switch to "Redo"?
