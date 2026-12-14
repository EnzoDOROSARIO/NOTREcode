I don't have my round-1 text in this context, so for question 2 I'm stating the positions I hold now rather than quoting myself.

## 1. Changes, ranked by impact

1. **Layout shift is still possible.** "Empty card not drawn" plus "fold after 60 s" means cards appear, shrink and vanish, and everything below moves. Rule: nothing reflows while the pointer is in the column or a float is open. Folds wait until the person looks away. A new Needs you card is the only shift allowed, and it eases in rather than jumping.
2. **Some states must escalate into Needs you.** These stay out of the column until they need action:
   - context fill above about 85%;
   - account quota nearly gone;
   - CI failed on the linked PR;
   - a helper agent or command failed.

   Each becomes one Needs you row that links to where the detail lives. Otherwise these signals only exist in a footer nobody watches.
3. **Failures don't fold on a timer.** They stay until the person opens or dismisses them. Dev servers stay while they're alive, because their URL rows are the most-clicked thing in the column.
4. **The Plan card must not repeat the todo tool call.** Show "3/7", the current step and the next step. Clicking jumps to the latest plan update in the conversation, and the full list appears only on expand.
5. **"Since you last looked" needs a definition and a limit.** "Looked" means the conversation was focused and the card was visible for about 2 s. Show dots only on Needs you, Running state changes and CI changes. Dots on everything become noise.
6. **No scrolling inside cards on a phone.** The sheet shows everything. Keep the 6-row scroll for the desktop only.

## 2. What I drop and what I insist on

- **Drop:** a separate Usage/Account card, and any compact "health" summary line. The footer is the right place.
- **Insist on:**
  - escalation by threshold (point 2);
  - failures persist until acknowledged (point 3);
  - every row links to its source (conversation step, PR, ticket) instead of copying it.

## 3. Strip, hover and pin details to fix

- **Hover corridor.** The float must be interactive, with clickable links. Moving the pointer from the icon to the float must not close it; close about 300 ms after the pointer leaves both.
- **Clicking inside the float** (a link, approve) shouldn't pin the column. Only clicking the icon pins.
- **Keyboard:** focusing an icon opens its float, Enter pins, Escape closes and returns focus to the icon.
- **Touch laptops and tablets have no hover.** First tap floats the card, second tap pins.
- **Drag-to-collapse needs hysteresis**, so the column doesn't flicker at 240 px. Double-clicking the handle toggles collapsed and open.
- **Never auto-expand** the column when Needs you appears. A badge plus an optional system notification is enough.
- **Strip icons appearing or disappearing shift the other icons.** Animate the change, and keep the Needs you slot at the top.
- **Phone bar:** show the text of the top-priority item (e.g. "Approve: run migrations?"), not a row of icons.

## 4. Score

**8/10.** The structure, order and exclusions are right. What's left is when cards change: shift, folding and escalation. Those details decide whether the column feels calm or twitchy.
