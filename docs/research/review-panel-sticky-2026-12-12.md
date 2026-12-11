# How should the Review panel keep its place while a long diff scrolls?

Owner, 2026-12-11 (two screenshots of the Review panel on `packages/sdk/src/generated/operations.ts`): the panel's top bar
(file count, viewed progress, totals, Unified/Split) scrolled away with the diff; its styles should match the Files
panel's diff; and a file scrolled past could be marked viewed, as a setting. Artifacts:
[artifacts/review-panel-sticky-2026-12-12/](artifacts/review-panel-sticky-2026-12-12/) (`council/r1`–`r3`: prompts,
image pairs, verbatim answers, the r3 `round.json`).

## 1. Reference

GitHub's pull request "Files changed" (pictures from docs.github.com, URLs in `council/*/b-ref.urls`): the review bar
stays on top, each file's head (fold, change count with five squares, path, open, Viewed, menu) sticks under it on a
light grey fill with one bottom border, and Viewed folds the file. GitHub marks viewed only by the checkbox; marking by
scrolling is this panel's opt-in.

## 2. What changed

1. The summary bar sticks at the top of the lane (44 px, one line, a bottom border; base, binary count and repositories
   give way first under 720 px), each file's head sticks right under it, and the desktop tree sticks under it too.
2. The file head reads in GitHub's order (fold, status, `+n −n` and squares, path) on desktop and phone, on a light
   fill (`bg-sidebar`). A rename reads `old → new`; a binary file no longer says "binary" twice.
3. `reviews.markViewedOnScroll` (Settings, default off): a file whose end scrolls above the lane's top is marked viewed
   and stays open where it is, so the lines being read never jump. Scrolling back up marks nothing.
4. The diff lines already read in the Files viewer's colours (`review-panel.effect.test.ts`, "the lines read in the
   Files viewer's colours"); nothing else was unified.

## 3. Council

| Round | Claude Opus | DeepSeek Flash | Folded after the round                                     |
| ----- | ----------- | -------------- | ---------------------------------------------------------- |
| 1     | 7           | —              | bar inset and bottom border                                |
| 2     | —           | 7 (6.5)        | head fill, counts beside the path, counts kept on phone    |
| 3     | 7           | 7              | rename arrow spacing, binary label once; `council:check` ✓ |

Three rounds under 8: stopped and handed to the owner. Open asks, all from the seats:

1. A copy-path button and a comment button in the head (Opus, Flash).
2. Viewed as a 28 px pill on phone (Opus): the 44 px touch target is the repository's phone rule, so it stays.
3. Square diffstat blocks instead of round dots (Opus): the blocks are shared with the tree.
4. A stronger sticky edge, a shadow under the stuck head (Flash).
5. The blue ring around the current file reads like a selection (Opus): the current file's existing mark.
6. Outside this change: phone diff rows are about 44 px tall; Unified/Split is hidden on phone.
