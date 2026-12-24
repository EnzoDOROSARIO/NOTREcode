# How do the best chat apps let someone scroll a very long history without empty screens? (2026-12-24)

**They keep words in view and let the scrollbar give way. None of the three read here reserves the height of the messages
it has not loaded: Telegram Web reserves nothing, Element rounds its list up to the next 400 px. NOTREcode reserved the
whole thread's estimated height, so one long drag landed on a screen of only grey rows. It now shows at most half a pane
of them.**

Read in their source on 2026-12-24: Telegram Web (`telegram-tt` `ebbfd41d2f08`), Element Web (`4825122f0b83`) and Zulip's
scroll and fetch code. Slack and Discord publish no source, so nothing here is claimed about them.

| Question                               | Telegram Web                                                     | Element Web                                                                | NOTREcode                                                            |
| -------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Room kept for messages not loaded      | None                                                             | Under 400 px: the list's height is rounded up (`PAGE_SIZE`)                | **Adapt**: at most half a pane, none at the thread's true ends       |
| Rows held                              | At most 80, 120 on a tall screen (`MESSAGE_LIST_VIEWPORT_LIMIT`) | Rows more than 6,000 px away are let go once the scroll is calm for 200 ms | Kept: 240 messages. **Adopt** the calm before the space below is cut |
| Scrolling back to messages read before | Drawn from the messages the page still holds, no server          | Read again                                                                 | **Adopt** Telegram's: next change, limited in bytes                  |
| A jump far away                        | Reads the page around the message (`LoadMoreDirection.Around`)   | Not read                                                                   | Already so (`around`, 2026-12-24)                                    |

## What it costs

The thumb of the scrollbar no longer stands for the whole thread: it moves as pages land. The turn rail shows the place
in the whole thread, from every turn's mark, loaded or not. The steady thumb was the reason for the old space (owner round
95); keeping both is not possible, because a steady thumb needs the grey screens this removes.

## Measured

A 3,000-message thread, a server that gives no answer, the scroll thrown to its end for 60 frames
(`plugins/threads/test/reading-kept.system.test.ts`): before, 43 of 60 frames going up and 25 of 60 going down showed no
message at all. The test asks for none.
