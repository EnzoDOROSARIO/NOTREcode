## 1. Products to study

- **Linear issue view.** It has the best mix of hierarchy and references: a breadcrumb like `Team › Parent › Sub-issue`, `↑/↓` keys to move between issues, and linked PRs and issues shown as small chips with their status. It is dense and works well from the keyboard.
- **GitHub PR header.** It fits many references into one line: the branch (`base ← head`), linked issues, and a status pill. It also shows that status works better as an icon than as a word.
- **VS Code remote indicator.** A single coloured chip shows where the work runs (`SSH: box-3`). Clicking it opens a picker for switching machines. People learn it once and never have to read it again.
- **macOS Finder path bar / Notion breadcrumb.** Each segment in the path is also a menu, so you can open the siblings of any segment without leaving the page.

## 2. What to copy and what to skip

- **Linear:** copy the breadcrumb with a sibling position counter (`3/7`) and the `j/k`-style stepping between siblings. Skip its large property sidebar; you only have one row.
- **GitHub:** copy link chips made of an icon, a short ID and a state colour (`#412 ●open`). Skip the full titles; put them in tooltips or the popover.
- **VS Code:** copy the machine chip on the far right, with a stable colour per machine and a switcher behind it. Skip the full hostname; show an alias.
- **Finder/Notion:** copy "each segment opens a menu of its siblings". Skip deep paths; collapse the middle segments into `…`.

## 3. How to build it, step by step

1. **Order by importance:** `[parent › … › current ▾ 3/7] [links] ——— [machine] [thread controls]`.
2. **Truncation:** the parent segments shrink first (`min-width` set to an icon plus about 8 characters). The current title shrinks last. Use middle ellipsis for IDs. Every truncated item gets a tooltip and an `aria-label`.
3. **Overflow:** measure the row with a ResizeObserver. Links collapse into a `🔗 3` counter that opens a popover listing them. Then the breadcrumb collapses to `‹ Parent` plus the current title. The machine chip is never dropped; at worst it shrinks to a coloured dot.
4. **Phone at 390 px:** show `‹` (back to the parent), the current title with `▾` (siblings sheet), the machine dot and a `⋯` menu (links and controls). Use a bottom sheet in place of popovers, with touch targets of at least 44 px.
5. **Keyboard:** treat the row as one tab stop using roving tabindex and arrow keys. Add shortcuts: `Alt+↑` for the parent, `Alt+←/→` for siblings, `L` for links, `M` for machine. Popovers use the combobox pattern with typeahead.
6. **Opening links in place:** linked items open in a side panel on desktop and as a pushed route on phone, so back navigation keeps working.

## 4. An idea you might not think of

**Use the machine colour across the whole view, not just in the chip.** Draw a 2 px top border on the thread view in that colour, and add a matching dot to the browser tab's favicon and title (`● box-3 · Fix auth`). With many threads across many tabs and machines, people will know where something runs before they read anything. This also covers your "no helper text" constraint. Sub-threads take their parent's colour, so the border also shows which family a thread belongs to.
