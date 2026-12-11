OUGABOUGA

**SHOWCASE**

**A. Root bar: a (product X) vs b (reference)**

| | layout | density | type | states | polish |
|---|---|---|---|---|---|
| a | 5 | 6 | 6 | 3 | 6 |
| b | 8 | 8 | 7 | 8 | 8 |

1. ⚠ **Ship b.** It shows the thread title, then a live "1 working" status with a spinner, and that status opens the list.
2. ⚠ a has no root title at all. "3 sub-threads" stands where the title should be, and it says nothing about their state (working, done, failed).
3. ⚠ a should copy b: title first, then a muted count/status button after it. The spinner shows while any child is running.

**B. Product X**

1. ⚠ **Sub-thread bar 6/10.** The parent / current path reads well. But the chevron sits on "default", so it looks like a model picker, and there is a real model picker ("S default ⌄") right next to it. That makes two "default" labels and two chevrons that do different things.
2. ⚠ **List 7/10.** Parent as heading, a check on the current thread, siblings below: all clear. The "default" on every row is noise when every model is the same. There is no running/done status. And the heading does not look clickable.
3. ⚠ **Phone bar 5/10.**
   1. On the sub-thread, "‹" and "⌄" are two small icons with no label next to each other, before a truncated title.
   2. On the root, "3⌄" is cryptic.
   3. The list header changes between screens: "Sub-threads" on the root, the parent title on a sub-thread.

**Top 3 fixes**

1. Put the chevron on the title, not the model. Show a model only when it differs from the thread's picker.
2. Add a status to each row and to the trigger (spinner / ✓ / ✕), as b does.
3. On phone, merge back and list into one tap target: the title button opens the list, and the parent row in the list goes back. On the root, use "Title · 3 ⌄".

**C. Outside this bar**

1. ⚠ The "All turns" filter row overlaps the "Today 12:55 AM" divider; the line runs through it.
2. ⚠ On phone, the Share button is an unlabeled boxed icon, heavier than the icons around it.
3. ⚠ The composer model "scripted/def…" is truncated even though there is room.
4. ⚠ The tab title duplicates the bar title on phone, which spends vertical space.
5. ⚠ The footer "Update · 13" shows on the sub-thread but not on the root, so the footer is inconsistent.

MEDIAN 6
