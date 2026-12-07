# Before switching profile, what changes? (Settings › Profiles › Compare, portability R4)

References: [GitHub compare](https://docs.github.com/en/pull-requests/committing-changes-to-your-project/viewing-and-comparing-commits/comparing-commits) names base and head above a grouped diff; [VS Code Profiles](https://code.visualstudio.com/docs/configure/profiles) lists a profile's contents (settings, extensions) in its editor. Built: a `Compare` on every other profile row opens, under it, `<active> → <profile>`, then Plugins / Theme / Layout / Settings with `from → to`, and `Use <profile>`. Captures: `apps/web/artifacts/profile-compare-*.png`, sheets `apps/web/artifacts/r61-port/sheet-compare-{1280,390}.png`.

| Round | Change                                  | Sol | Opus | Flash | Median |
| ----- | --------------------------------------- | --- | ---- | ----- | ------ |
| 1     | inline grouped diff                     | 7   | 6    | 7.5   | 7      |
| 2     | both profiles named above, Use under it | 8   | 7    | 8     | 8      |

Left, with reason: a full-height detail pane (Opus): the profile list lives inside Settings' section column, a second pane is a Settings layout change.

## sol r1

OUGABOUGA

**SHOWCASE**

| Side | Layout | Density | Type | States | Polish | Switch clarity |
| ---- | -----: | ------: | ---: | -----: | -----: | -------------: |
| a    |   9/10 |    8/10 | 8/10 |   8/10 |   8/10 |           2/10 |
| b    |   6/10 |    6/10 | 7/10 |   6/10 |   6/10 |           8/10 |

1. **a** gives profiles a dedicated list and detail pane. The **In use** marker makes the current profile easy to spot. Contents shows what the selected profile includes, leaving the user to infer what switching would change.
2. **b** shows `prompt-stash off → on` and `approvals.mode auto-edit → ask` under **review**, including on phone. The first row is clipped at both widths, and the comparison never names its source profile in either shot. ⚠ Theme and layout coverage is unverified.
3. **Ship b.** Its preview answers the decision the user came to make. For that job, a should copy b’s grouped `from → to` diff, name both profiles above it, and put the switch action below it.

Switch clarity counts for half the overall score. Scores are rounded.

SCORES a=5 b=7

## opus r1

OUGABOUGA

**SHOWCASE**

**A: reference (VS Code Profiles)**

1. ⚠ Layout 8: a profile list on the left and the selected profile's details on the right. Clean.
2. ⚠ Density 7: lots of air, but nothing important is missing.
3. ⚠ Type 8: big heading, clear hierarchy.
4. ⚠ States 7: the "✓ In use" badge on the active row is obvious, and row actions show on hover.
5. ⚠ Polish 8.
6. ⚠ Shows what switching changes: 2. It only lists one profile's contents (Settings, Extensions…) and has no from → to against the profile in use. It fails the need.

**B: ours**

1. ⚠ Layout 5: the compare opens inside a scrolling box nested in the page. Leftover text ("Changes nothing. Built in") is clipped at the top. "Saving to" floats below with no clear link to the list.
2. ⚠ Density 6: the diff is compact and good. The rest of the page feels crowded.
3. ⚠ Type 6: monospace keys with grey `off → on` read well. Section headings are small.
4. ⚠ States 6: on the phone, Compare shows as pressed. On desktop it doesn't. "Create" greyed out when disabled is fine.
5. ⚠ Polish 5: the nested scroll and the cut-off row hurt.
6. ⚠ Shows what switching changes: 7. It gives the exact plugin and setting changes, from → to. But it never says "review vs alex (in use)", it has no theme or layout rows, it has no "everything else unchanged" line, and there is no Use button at the end of the diff.

**What B should copy from A**

1. Show the selected profile in a full-height detail pane, not a box nested in the list.
2. Put an "In use" badge on the active row.
3. Use a big heading for the selected profile.

**Ship:** B. It is the only one that meets the need. Fix the nested scroll and name the profile it compares against first.

SCORES a=5 b=6

## flash r1

**a (reference):** layout 8, density 8, type 8, states 8, polish 8, change clarity **2** — clean two-pane manager with a clear “In use” state, but no Compare or from → to diff, so it fails the core need. Overall ≈7.0.

**b (ours):** layout 7, density 7, type 7.5, states 7.5, polish 7, change clarity **9** — the inline Compare panel clearly names changed plugins/settings and shows `off → on`, `auto-edit → ask`; active profile is less obvious in the list and controls feel cramped in the settings modal, especially on phone. Overall ≈7.5.

**Copy:** a should copy b’s inline Compare + from→to diff. b should copy a’s dedicated profiles-manager shell, calmer spacing, and explicit “In use”/selected-row treatment.

**Ship:** b — it answers “what will switch change?”; refine it with a’s manager chrome.

SCORES a=7.0 b=7.5

## sol r2

OUGABOUGA

## SHOWCASE

1. **A** — Layout 9/10 · Density 8/10 · Type 9/10 · States 8/10 · Polish 9/10 · Switch clarity 2/10. The profile rail is easy to scan, the “In use” marker is clear, and the detail pane has strong hierarchy. It shows what Default contains and leaves the effect of switching to inference.
2. **B** — Layout 7/10 · Density 6/10 · Type 7/10 · States 7/10 · Polish 7/10 · Switch clarity 9/10. `alex → review` names both profiles. The grouped diff shows `prompt-stash` going `off → on` and `approvals.mode` going `auto-edit → ask`. Generic settings controls crowd the phone view, and two “Use” buttons compete. Theme and layout diffs are unverified.
3. **Copy** — A should borrow B’s current → candidate heading, grouped before → after values, and switch button below the diff. B could borrow A’s persistent “In use” marker.
4. **Ship B.** Switch clarity carries half the overall score.

SCORES a=5 b=8

## opus r2

OUGABOUGA

**SHOWCASE**

A. ca (reference profiles manager)

1. Layout 8: list on left, details on right. "In use" sits right on the active row, and the big heading makes the page easy to scan.
2. Density 7: lots of air, but nothing is wasted.
3. Type 8: clear sizes, from heading to section title to row.
4. States 6: the in-use row is clear. There are no hover, compare or empty states.
5. Polish 8: icons, aligned columns and the Snippets/Extensions expanders are consistent.
6. Shows what switching changes 2: it only lists what one profile holds. There is no from → to and no comparison against the profile in use.

B. cb (ours)

1. Layout 6: the modal feels cramped. The list starts cut off at the top (half of a "Changes nothing. Built in" row shows). "Back to the defaults" floats loose, and the "Saving to" toggle has nothing to do with comparing.
2. Density 7: the diff is tight and readable. The create form below it is crowded.
3. Type 6: monospace keys with grey from → to work. "alex → review" is too small to read as the diff's title, and the subtitle under "Profiles" is filler.
4. States 7: Compare stays highlighted on phone and "Use review" is a clear next step. The grey Create button looks disabled with no reason given.
5. Polish 5: rows clip, buttons are different weights (Use is outlined, Edit and Compare are plain), and the compare block has no edge of its own.
6. Shows what switching changes 8: this is exactly the need. It lists changes grouped as Plugins and Settings with old → new values, then the switch button. ⚠ Theme and layout don't appear, so I can't tell from these images whether they are compared or just unchanged.

What b should copy from a:

1. A list and details split on desktop, with the diff in the details pane.
2. "In use" next to the active profile's name.
3. Row actions shown on hover.
4. A clear page heading.
5. Collapsible groups that show a count, e.g. "Plugins (1)".

Ship **b**, with a's structure.

SCORES a=6 b=7

## flash r2

**a (reference):** layout 8, density 7, type 8, states 7, polish 8, change clarity 2. Clean master-detail layout, clear “In use” and selected states, good spacing; but switching impact is invisible.

**b (ours):** layout 7, density 7, type 7, states 8, polish 6, change clarity 9. The open Compare view explicitly shows active→target, plugin off→on, setting auto-edit→ask, plus “Use review”; mobile keeps the same diff. Weaker visual hierarchy, spacing, and Compare grouping.

**What to copy:** b should copy a’s stable master-detail, “In use” badge, selected-row treatment, and tighter vertical rhythm. a should copy b’s inline from→to diff and apply CTA.

**Ship b:** it meets the core “what will change?” decision need; polish is fixable, missing change visibility is not.

SCORES a=7 b=8
