I don't have my round-1 answer in this context, so in question 2 I'm stating what I'd keep or drop now, not quoting myself.

## 1. Changes, ranked by impact

1. **Phone: one context sheet instead of a siblings sheet plus the ⋯ menu.** Inside ⋯, references and the machine are effectively hidden, and on phone the person still can't see what the thread is linked to. Make tapping the title open a single sheet with these sections:
   - Parent
   - Siblings, with state glyphs
   - Sub-threads
   - Links
   - Machine

   ⋯ keeps only actions.
2. **Show sub-threads of non-root threads.** The default shows a sub-thread count only on root threads. A mid-tree thread with children has no way to reach them. Add a "Sub-threads" section to the ⌄ list, below the siblings.
3. **Machine chip: fix what "another machine" means.** A phone is never the runner, so as written the chip would show on every phone thread. Show it when the thread runs somewhere other than the person's default machine. Also show it, with a status dot, whenever that machine is offline or unreachable. An offline worker is the case where the person most needs to see it.
4. **Set a truncation order for narrow desktop widths.** Collapse in this order:
   1. Middle crumbs into `…`
   2. Reference chips into `+N`
   3. Parent title, ellipsized to about 12 characters
   4. Current title, last

   The machine chip never hides.
5. **Add a state glyph to the parent crumb.** If the parent failed or finished, that changes what the person does next, and it costs about 8 px.
6. **Keyboard.** The parent crumb, the ⌄ button, each chip, `+N` and the machine chip are separate tab stops. ⌄ needs an accessible name ("Sibling threads"). Escape returns focus to the button that opened the list.

## 2. Drop / insist

- **Drop:** a per-machine colour border, the `3/7` counter, and global shortcuts. They add noise or collide with other shortcuts.
- **Insist:**
  - The machine chip shows offline status, not just a name.
  - Phone gets one sheet for all context, not two.
  - Reference chips show their state: the PR's merged/open/draft glyph and the ticket's status colour dot. An id alone is enough to identify the item, not to decide whether to open it.

## 3. Score

**7.5/10.** The desktop structure is right and dense. Phone reachability of links, the mid-tree children gap, and the ambiguous machine rule are what hold it back. With changes 1–3 it's a 9.
