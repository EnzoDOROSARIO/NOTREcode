1. **Best products to adapt**
   1. **Cloudflare dashboard resource lists** — dense resource table + right inspector.
   2. **Datadog Monitors** — multi-window status cells, restrained status colours.
   3. **Linear** — keyboard-first list, inline actions, non-shifting toast feedback.

2. **What to copy / skip**
   - **Cloudflare:** copy fixed-height grouped rows, left status icon, selected-row treatment, right inspector, inline on/off, overflow menu. Skip cards, hero filters, oversized empty states.
   - **Datadog:** copy compact multi-metric cells, muted/spent states, sortable columns, column visibility, side detail for full labels. Skip chart-heavy dashboards and loud alert colours.
   - **Linear:** copy `j/k`/Tab navigation, command menu, inline rename, 4–8 px radii, quiet borders, toast overlay with `aria-live`. Skip issue-specific metadata and decorative gradients.

3. **How to build the page**
   1. **Shell:** header with title, provider filter/search, “Add account”. Main area is a full-width accounts table grouped by provider; selecting a row opens a 360–420 px right inspector, or a sheet on phone. No subtitle.
   2. **List row:** fixed ~40 px. Status icon, account name, provider, priority handle/order, on/off, sign-in state, quota strip, overflow menu. Keep status as icon/colour separate from name. Row click selects; all actions keyboard reachable.
   3. **Quota strip:** fixed slots for common windows: `5h`, `Wk`, `Mo`, `Opus`, `API`. Each slot: 2–3 char label, micro-bar, remaining %, relative reset (`1h 53m`). Spent = dimmed; off/signed-out = grey with icon. Extra windows go into `+2` popover. Do not wrap; use fixed slot widths and abbreviations.
   4. **Reset times:** relative in row; absolute day/time on hover/focus popover and always in detail. Full labels live in detail, not in narrow rows.
   5. **Detail:** rename, sign in again, remove, routing on/off, models shown/hidden/favourited, default effort, context window, PAYG toggle, all windows with absolute resets. Reorder accounts in the list, not detail.
   6. **Feedback:** fixed toast region, `aria-live`, never replacing the subtitle. Inline validation stays inside fields/popovers. Preserve focus after rename/toggle/remove.
   7. **Mobile:** one-column compact rows: name/status + four tiny quota slots; tap opens full-screen detail sheet. No tall cards.

4. **Idea not usually considered:** a **routing dry-run**: choose a model/effort and show which account the harness would pick now, the fallback chain, and what the next turn would do to quota. Pair it with a thin reset-timeline ribbon showing the next windows to free up.