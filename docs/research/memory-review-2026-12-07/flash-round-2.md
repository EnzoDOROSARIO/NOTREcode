**Screen A scores**

- **Layout: 8/10** — Clear settings frame, sticky-feeling group card, sensible desktop split and phone stacking. Archived tab loses focus by mixing note results with memory-plugin settings.
- **Density: 7/10** — Desktop is comfortable; phone is long, and the promised selected-items action is absent. Group actions plus per-item actions are close but need a clearer batch state.
- **Type: 8/10** — Strong hierarchy: title, group, reason, diff. Status text is quiet, maybe too quiet for “Applied.”
- **States: 7/10** — Applied fold-to-one-line, checkbox, neutral Archive badge, quiet per-item Apply, Unarchive all read correctly. Missing visible “Apply N selected” state.
- **Polish: 7.5/10** — Diff uses red/green rows and word highlights, but highlights look sparse/inconsistent versus b1. Small radii and quiet borders are respected; no pill look.

**Overall: 7.5/10** next to b1. Close to the GitHub suggested-change reference, but b1 still communicates the exact proposed diff and primary action more decisively.

**Fixes, ranked**

1. **Add “Apply N selected”** on Review, near the tab header or as a sticky bar on phone. Hidden/disabled at 0; updates with checkboxes. This is the biggest missing round-2 requirement.
2. **Move “Memory enabled” and “Config” out of Archived** into Notes/General. Archived should be search + archived-note list only.
3. **Make diff treatment consistent:** label the block “Proposed change,” show minus/plus or line context, and highlight only genuinely changed words. Current highlights don’t fully match b1’s precision.
4. **Strengthen applied-row affordance:** add a check/status icon and actionable “View in Archived” link treatment; “Applied” currently reads too quietly.
5. **Tighten phone review rows:** keep per-item controls, but avoid repeating full action rows for every item without a persistent selection action.

**Ship as is?** No. It is close, but fix 1 and 2 before shipping.
