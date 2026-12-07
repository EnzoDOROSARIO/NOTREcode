OUGABOUGA

**SHOWCASE**

**Pair 1 (desktop): A = model picker, B = Agents account popover**

1. A wins on look. It is a clean two-pane layout: a list with a quota % per row on the left, detail and fallbacks on the right. But it never orders accounts.
2. B does the actual job: the checkbox list, `next` badge, order numbers, and the "Keep this order" and "Then any other account" toggles are all there.
3. B fixes:
   1. The popover (right column) covers the "Likely next: deepseek-v4.1-flash via C…" line and the Harness field. Anchor it below that line, or pin "Likely next" inside the popover's header.
   2. Copy A's per-account quota (e.g. "73%") onto each account row. Right now Alex is checked as #2 while "signed out" shows only in small orange text. Dim that row or flag it as skipped.
4. I'd ship B after these fixes.

**Pair 2 (phone): A = Agents account sheet, B = model picker**

1. The A popover covers the second model row and the "Likely next" line. The model name is cut to "deepseek-v4.1…", and the "Primary" label and arrows crowd it.
2. B is roomy, but it's a desktop panel squeezed onto a phone, and it has no account ordering.
3. A fixes:
   1. Make the chooser a bottom sheet or an inline expansion, not an overlay.
   2. Give the model name its own full-width line, and put "Primary" and the arrows on a second line.
4. I'd ship A after these fixes.

**Pair 3 (desktop): A = Harnesses settings, B = Toolbox**

1. B: one row per tool, a "2025.3.1.1 → 2025.3.3" version line, a single blue Update button, and Update all at the top right.
2. A: "update available", Details and Update all compete for attention, there's no target version, and the long Nix path paragraph adds noise.
3. A fixes:
   1. Show the version as from → to next to the name, and only one Update button on the name row.
   2. Move the path and explanation behind Details. Move the "6 CLIs" Update all into the header.
4. I'd ship A after fixes, because B has no dependents (accounts, profiles).

**Pair 4 (phone): A = Toolbox, B = Harnesses**

1. In B, each account and profile chip gets its own line, the Update button wraps onto its own row, and the description under the heading is a tagline.
2. B fixes:
   1. Wrap the chips onto one line and put the status and Update on the name row.
   2. Drop the tagline and collapse the description.
3. I'd ship B after fixes, for the same reason as pair 3.

Scores:

pair1: A=8 B=6
pair2: A=5 B=8
pair3: A=6 B=9
pair4: A=9 B=5
