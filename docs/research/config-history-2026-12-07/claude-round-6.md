OUGABOUGA

**SHOWCASE**

**A. Scores, screen A**

1. Layout **8/10**: one card per change, three lines each, and Revert, Reverted and Now share one right column. On desktop, nothing wraps. The gap between the Search divider and the key filter (≈40 px) is too big.
2. Density **7.5/10**: three lines per row fits. The `installation` chip repeats on every row even when every row is the same layer. That is noise, and on phone it competes with the value.
3. Type **8/10**: keys and values in mono, strikethrough on the old value, red and green tints, "Reverted"/"Now" in full ink. Line three reads well.
4. States **7/10**: reverted, moved-on, filtered and hover states all show. Not shown: empty filter result, loading, failed Revert. On phone, line three of row 1 wraps and leaves `12:59:24 ·` alone on its line (a2). That breaks your no-orphan rule.
5. Polish **7.5/10**: radii are small, borders quiet, no pill look, touch targets ≈44 px on phone. The success line says "Removed … from the installation", which does not match the Revert you pressed.
6. **Overall: 7.5/10.** The references b1 and b2 get ~8 for being lean, but they show no before/after or who made the change, and screen A does. Screen A carries more information and only gives up a little calm.

**B. Fixes, ranked**

1. Phone line three: keep time + caller on one line (`white-space: nowrap` on the meta line, ellipsis on the caller), or move the verb (`· reverted`) onto line one.
2. Success line: say `Reverted backlog.leaseMinutes to not set (installation)`, so the wording matches the button you pressed.
3. Layer chip: hide it when a layer filter is active (it repeats the filter), or make it muted text instead of a filled chip. Phone gets room back.
4. Spacing: cut the gap above the key filter to 12–16 px so the filter sits close to the list.
5. States: add an empty result ("No changes match `activity`") and an inline error on a failed Revert. Neither has been checked.

**C. Ship?**

Ship after fix B1 (one CSS line). B2 to B5 can come in a follow-up.

⚠ This is from the screenshots only. Tooltips, keyboard focus and the empty and error states were not seen.

**FEEDBACK NEEDED**

1. On the revert row (row 1), should Revert be offered? Right now it undoes the undo, which is allowed, but it may confuse people. Hiding it would cost one condition in the code.
