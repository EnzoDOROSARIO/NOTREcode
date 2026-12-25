# The buttons above the message box: a quieter look (2026-12-25)

Ask xa5fvygx: the owner likes what the buttons do and finds them ugly or odd. The question was the look and the words only,
never the scrolling. Outcome: **nothing built**. Three rounds of the visual council ended below the 8 a redesign needs; the
owner gets one page with today and the last version side by side.

## What others do

| Product          | What it does                                                                                                          | How we know                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Telegram Web     | One column of round icon buttons at the right; the arrow down is last, the others show only while they have something | [source](https://github.com/Ajaxy/telegram-tt/blob/master/src/components/middle/FloatingActionButtons.tsx) |
| Slack            | One "Latest messages" button over the message box                                                                     | [described by a third party](https://slack.green/en/blog/slack-jump-to-date)                               |
| Discord          | One bar, words at the left                                                                                            | [measured by a third party](https://github.com/VRonGitHub/RustCord/pull/136)                               |
| Zulip, Discourse | A round arrow, and a "2 / 127" progress control, both over the text on a phone                                        | own pictures of the public sites, given to the judges                                                      |
| The standard     | A group is a toolbar from three controls on, with one Tab stop                                                        | [WAI-ARIA toolbar](https://www.w3.org/WAI/ARIA/apg/patterns/toolbar/)                                      |

## The rounds

Judges: Opus 5.5 and Gemini 4 Hydrogen. Astra and DeepSeek Flash had no usable account.

| Round | Wide screen | Phone   | Median |
| ----- | ----------- | ------- | ------ |
| 1     | 7 and 8     | 7 and 7 | 7.5    |
| 2     | 7 and 8     | 6 and 7 | 7      |
| 3     | 8 and 8     | 7 and 7 | 7.5    |

The brief of round 2 said the "Your messages" button always shows; it shows only where `web.threadMarks` asks for it. Round 3
had the right brief. Today's wide look was judged too: 6 and 6 in round 1, 5 and 6 in round 2.

## The last version

- Wide: flat 28 px buttons, 4 px clear of the message box, each with an icon and words ("Newest" or "3 new" for the bare arrow);
  they make way while the list of notes is open.
- Phone: icon above word, 44 px high, one fixed place each. The row is 52 px high instead of 32.

What still counts against it: on the phone "Sent", "Last sent" and "Go back" are unclear to both judges, and five buttons are
tight at 390 px. On a wide screen a narrow window with all five buttons is not drawn, and "Your last message" moves about 13 px
when "Newest" becomes "3 new".
