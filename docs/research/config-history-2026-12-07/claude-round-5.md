OUGABOUGA

## SHOWCASE

**A. Scores for screen A**

1. Layout **8/10**. Three-line rows read well, and Revert, "Reverted <time>" and "Now <value>" share one right column (a1, a3). There is about 40 px of dead space between the header divider and the key filter (a1, y≈230–270).
2. Density **8/10**. Rows are about 84 px, tight but readable. The TODAY header and the status line sit close to the list.
3. Type **7.5/10**. Monospace keys and values contrast well with the sans meta line. The italic, unboxed "not set" sits on a different baseline than the boxed values beside it.
4. States **8/10**. All four states show clearly: before/after diff, reverted, "Now 500", and the tinted selected chip. The status line is one sentence. The first Revert in a3 is grey-filled in a still screenshot, so it may be a stuck hover or pressed state.
5. Polish **7.5/10**. In the `advisor.model` row the `installation` chip wraps onto its own line on both desktop and phone. A key never gets cut and no word is orphaned, but this chip is.
6. Overall **8/10** next to the references. b1 and b2 are lighter lists of names and times, with no before/after values and no per-row result. Screen A carries more information and is still easy to scan.

**B. Fixes, ranked by impact**

1. **Layer chip wrap (row line 2):** keep the before → after values and the chip on one line that cannot wrap. Let the after value shrink and cut it with "…", showing the full value on hover. The chip should never drop to its own line.
2. **Gap above the key filter:** cut the space under the header divider from about 40 px to 16 px. This is page layout, not component styling.
3. **Who on line 3:** check what `web-dev` is. If it is not a person, add its kind (`web-dev · agent`) so it follows the rule you set.
4. **Revert button state (a3):** check that the grey fill is real hover. If the state is left over after a click or focus, remove it.
5. **"not set" alignment:** put "not set" in the same box as the values, styled as muted, so the baselines on line 2 line up.

Not checked: the empty state when a filter matches nothing, and the tap target height of rows on phone. The phone Revert buttons and layer chips do look about 44 px tall.

**C. Ship?** Yes, after fix 1. Fixes 2–5 can come in a later pass.

## FEEDBACK NEEDED

1. Is `web-dev` a person or a tool caller? Fix 3 depends on the answer.
