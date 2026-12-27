# How should What's new read when a day brings 30 to 200 changes? (2026-12-27)

**Take the version that groups by area**: a heading per day or per week, under it each area named once in a quiet left
column, its changes as plain sentences beside it, and a dot in the margin while a line is unread. Three Opus seats chose
it over a plain list with the area name on every line, and scored it 8, 8 and 8 beside Linear, Raycast, GitHub and
Notion.

The question: the owner refused the first What's new panel ("this looks ugly as fuck; improve it") and asked for
summaries per day or per week. Each change is one written sentence, a time and the part of NOTREcode it touches; there
are no pictures, no releases and no severity. On main, 219 changes a person can see landed in one day and 1,714 in seven
(`Changelog:` lines counted on 2026-12-27), so the list can never be read whole.

## Candidates

Source kinds: **looked at** (the page captured on 2026-12-27 at 1280 and 390 px), **recall** (two Opus seats and us, not
checked today).

| Finding | Who | How known | Constraint | Today (refused version) | Verdict |
| --- | --- | --- | --- | --- | --- |
| The date is quiet in a left column, the words carry the ink at its right | Linear, Raycast, GitHub, Notion changelogs | looked at | wide panes only; a side panel and a phone stack them | raw dates in each box | adapt: the left column names the area, the day is the heading |
| A small area tag beside a one-sentence line, no frame | GitHub changelog | looked at | our areas come from the revision title's scope | plugin id and version as a title | copy the label, skip the coloured tag |
| Fixes as short plain lines under one heading | Linear changelog | looked at | none | a box around every entry | copy |
| Unread grouped by place, cleared in bulk | Slack Unreads | recall | none | a button in every box | copy the bulk clear as one icon; skip the clear per group |
| "Last visit" says where you stopped, without a click | Discourse | recall | a line assumes strict time order, which an order by area breaks | none | adapt: a dot per line that clears once the line was on screen for 2 s |
| Many small changes stay scannable under product areas | VS Code release notes | recall | none | none | copy |
| Counts per area, busiest first, as the summary | both seats of the ask round | recall | says where, not what | none | copy: costs nothing, always true |
| A model writes the summary | several release-note tools | recall | costs tokens for every day and every reader | none | skip; no setting until someone asks |
| New / Fixed / Changed split by opening words | both seats of the ask round | recall | guessed from wording, wrong often enough to distrust | none | skip; the writer would have to say it |
| Ranking by the parts this person opens | one seat of the ask round | recall | needs local usage counts | none | skip for now; a good next step if the cap hides what matters |

## What we could not check

1. Arc's release notes answered 403 to the capture, so nothing here rests on Arc.
2. Slack, Discourse and VS Code are from memory: their views sit behind a sign-in or were not opened.

## The council

Three seats, all Claude Opus 5.6 as the brief asked, so no second provider checked the result. Each saw the pictures at
1280 px, side panel and phone, light and dark, beside the captured references.

| Round | Version | Medians | What it changed |
| --- | --- | --- | --- |
| 1 | by area | 7, 7, 7 | chosen by all three; room for the dot at a narrow pane's edge, tighter groups, the summary on its own line, Show more on the sentences' edge, a dot on it when it hides something unread |
| 1 | area name on every line | 7, 7, 6 | dropped: the name repeats, and the order does not match the summary |
| 2 | by area | 8, 8, 8 | after the scores: larger headings, "4 other areas" instead of "8 more", more space above an area name, the dot further from the text |

The four changes after round 2 were not scored again. Left as they are, because shared parts own them: inline code sits
slightly low on its line, and the Show more button has the weight of every small button.
