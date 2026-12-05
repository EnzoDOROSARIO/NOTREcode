# Backlog: opening an item and writing in it, as Linear and DSH do (2026-12-05)

Owner round 28, items 12 and 13 (r28-img13..16): the feed composer has no `@` threads, skills or projects, no menus, no
attachments, and selected text in it turns unreadable; opening an item pushes the board aside (a 440 px column steals
the last column, r28-img16); the comment box is a textarea. "Really replicate Linear's views." This note extends
[backlog-redesign-2026-12-05.md](backlog-redesign-2026-12-05.md) (anatomy of board, list, feed) with the two things it
left out: **how an item opens** and **what you write with**.

## Sources

1. Linear docs: [Board layout](https://linear.app/docs/board-layout) ("Use Space while hovering your cursor over a card
   to peek for more detail, or open the issue to see all properties"), [Custom views](https://linear.app/docs/custom-views)
   (peek is a default; hold Space), [Display options](https://linear.app/docs/display-options) (`Cmd/Ctrl B`). Linear's
   own peek page now answers 404 (removed by Linear).
2. Linear's web app _(recall, no session this run; rule 19)_: what the peek and the issue page look like, below.
3. A third-party "Side Panel for Linear Issues" extension
   ([Chrome Web Store](https://chromewebstore.google.com/detail/side-panel-for-linear-iss/ccphihegkbcpjihbejgfjkbmclpjgjea))
   exists because Linear's own open is _not_ a side panel: Space peeks over the list, a click opens the full page.
4. DSH / dshfiles backlog: `item-peek.tsx` and `composer.tsx` take `ComposerTools` from the host
   (`@dshfiles/dshx/client`): the backlog's capture box, its description editor and its reply box are the host's
   composer, with the thread composer's `@` list, `/` commands and attachments.

## 1. How Linear opens an issue

| Way             | What happens                                                                                                           | Board under it                       |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Click, `Enter`  | The issue page replaces the view (breadcrumb `Team › ENG-142`, `↑`/`↓` to the previous/next issue, `Esc` back)         | kept: same scroll and focus on return |
| `Space` (peek)  | A panel slides over the right of the view, about half its width, raised (shadow, hairline); `Space`/`Esc` closes it    | **not reflowed**: columns stay put   |
| Peek + `j`/`k`  | the highlight moves in the list behind, and the peek follows it                                                        | —                                    |
| Phone           | the issue page, full screen                                                                                            | —                                    |

Issue page anatomy _(recall)_: a main column (title 20–24 px semibold, description, sub-issues with a progress bar, one
activity + comment timeline, a comment composer at the end) and a properties sidebar on the right (~280 px: Status,
Priority, Assignee, Labels, Project, Estimate, Due date), separated by a hairline. The peek draws the same issue in one
column: properties as rows under the title.

## 2. What you write with

| Need                                   | DSH / dshfiles                                     | maocode before                                  |
| -------------------------------------- | -------------------------------------------------- | ----------------------------------------------- |
| `@` threads, files, skills, items      | the host composer's list                           | none: a textarea                                |
| `/` commands, `+` menu                 | the host composer's                                | none                                            |
| References drawn as chips              | yes (Lexical `ReferenceChipNode`)                   | raw tokens                                      |
| Capture grammar (`bug:`, `!1`, `#tag`) | live chips under the field                         | painted under a transparent textarea: selected text vanished (r28-img14) |
| Attachments                            | files stored with the item                         | none (no item file store; plans/31)             |

## 3. Verdicts

| Element                         | Best              | Verdict                                                                                                             |
| ------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| Click / Enter opens             | Linear            | **copy**: the item page covers the board (one layer, board kept underneath, so its scroll survives); Esc returns   |
| Space peeks                     | Linear            | **copy**: an overlay on the right, 50 % / 400–640 px, shadow; the board does not move; j/k follow                  |
| Item page layout                | Linear            | **copy**: main column + 280 px properties sidebar; one column under 720 px                                         |
| Phone                           | Linear            | **copy**: both are full screen                                                                                     |
| Capture, feed and comment boxes | DSH               | **copy**: the page lends its thread composer to plugin islands (`@maocode/web-plugin/composer`)                   |
| Capture grammar painting        | dshfiles          | **adapt**: keep the parsed chips under the field; drop the painted copy (it is what broke selection)              |
| Attachments                     | dshfiles          | **skip for now**: needs an item file store; `@f:` mentions a project file meanwhile                                |
