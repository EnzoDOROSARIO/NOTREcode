# How should a phone filter its thread list in one tap?

A row of chips under the search, one press each, that scrolls sideways. It holds All, the states and the first projects,
and sets the same scope as the View menu, so there is one filter with two ways in. It costs the list one 44 px row and
can be hidden in Display. The idea comes from pull request #136 by OzakIOne, whose own list and page we do not take.

## References

1. Telegram, chat folders: <https://telegram.org/blog/folders> (seen in a screenshot). Tabs over the chat list on a
   phone: All Chats first, then the person's folders, one marked.
2. Telegram, how folders are reached and ordered: <https://www.itechguides.com/how-to-sort-telegram-channels-into-custom-tabs/>
   (documented).
3. Slack, tiles on a phone's Home: <https://slack.com/help/articles/29788684062739-Customize-the-Slack-mobile-app>
   (documented). The person picks and hides them.
4. GitHub Mobile, shortcuts: <https://github.blog/changelog/2022-01-13-introducing-shortcuts-on-github-mobile/>
   (documented). A saved filter one press from Home.
5. Pull request #136, its threads tab (read in source). Chips for all, active and each project over its own list.

## Findings

| Finding                                       | Who            | How known          | Constraint                      | Ours before                       | Verdict                                                    |
| --------------------------------------------- | -------------- | ------------------ | ------------------------------- | --------------------------------- | ---------------------------------------------------------- |
| Filters sit over the list, in view            | Telegram, #136 | screenshot, source | the first thread must stay near | behind the View menu, two presses | adopt, one 44 px row                                       |
| All comes first and is marked when it applies | Telegram       | screenshot         | a creator filter counts too     | Clear filters in the menu         | adopt: All is Clear filters                                |
| The row scrolls sideways, the page does not   | Telegram       | screenshot         | 390 px wide                     | none                              | adopt                                                      |
| One is picked at a time                       | Telegram       | screenshot         | the View menu ticks several     | several                           | reject: a state chip ticks as the menu does, projects swap |
| The person chooses what is there              | Slack, GitHub  | documented         | no second list of settings      | saved views, Display switches     | adapt: Display › Phone › Filter row hides the whole row    |
| A project is a filter beside the states       | #136           | source             | many projects                   | Projects in the View menu         | adapt: the first six, the rest stay in the menu            |

## Skip

1. #136's own thread list, search and state names: a second list of the same threads.
2. Counts in the chips: the cards under them count already.
3. A chip row on a wide page: the View menu is one press away there and the pane is narrow.

## Couldn't check

1. How Telegram behaves past its tenth folder, and Slack's tiles on a device: no signed-in phone was used.

## Visual council

Three rounds on 2026-12-26 next to Telegram's folder tabs, one prompt in every round. The row stays **below the bar of 8**:

| Round | What changed before it                                          | Telegram (Opus, Astra) | Ours (Opus, Astra) | Ours, median |
| ----- | --------------------------------------------------------------- | ---------------------- | ------------------ | ------------ |
| 1     | first version                                                   | 8, no answer           | 5, no answer       | 5            |
| 2     | redrawn after round 1                                           | 8, 9                   | 6, 8               | 7            |
| 3     | no outline on an unpicked chip, closer to the search, end fades | 8, 9                   | 6, 8               | 7            |

DeepSeek Flash is missing in each round: both OpenCode Go accounts had spent their month. Astra had no room for round 1.

Both seats would ship chips that combine rather than Telegram's tabs, which show one filter at a time. Still open:

1. **How strongly a picked chip shows.** Opus asks for a solid accent fill with a check mark, Astra for a tinted fill with
   a small check. `apps/web/DESIGN.md` keeps the accent to an edge and a wash for what is selected.
2. **The two count cards under the row** say what the section headings say, and cost the first thread about 60 px. Both
   seats would drop them. They were there before and the owner uses them, so this change leaves them.
3. **The fill of an unpicked chip.** Opus asked for it in round 2, Astra calls it too heavy in round 3.

After round 3 the project mark centres two wide letters and is 18 px in a chip; no seat has seen that.
