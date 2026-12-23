# Which subagents should a parent row show without being asked?

Replicate Buildkite's build sidebar: what works, failed or needs you stays in sight, and what waits on its own folds into
one counted line you can open. Departures:

1. The line sits under each parent row, not once for the whole list: our rows are a tree, and the count belongs to the
   thread that delegated.
2. A waiting subagent with one below it that works, failed or needs you is not folded: Buildkite's steps have no such depth.
3. The opened line is not remembered across a reload, as "Show N finished" beside it is not. Buildkite remembers it.

Owner, 2026-12-23: "i can definetely see a lot more thread now; tho i dont think they all should be shown?? we went from
not enough to too many.. 11 working right now". The limit set with it: every subagent at work stays visible.

## References

1. **Buildkite, the build page** (leader; [docs](https://buildkite.com/docs/pipelines/build-page), _documented_): "For large
   builds, group the sidebar by state and collapse lower-priority states such as Waiting and Passed." and "Steps grouped
   under Waiting for input need your action, so they're kept near the top instead."
2. **Claude Code, agent view** (leader; [docs](https://code.claude.com/docs/en/agent-view), _documented_): Needs input and
   Ready for review sit above Working and Completed, a group header folds its group, and older completed sessions fold into
   "… N more". A sleeping loop stays inside Working with a countdown.
3. **macOS notifications** (another domain; [guide](https://support.apple.com/guide/mac-help/view-notifications-mchl2fb1258f/mac),
   _documented_): a stack stands for its group, opens in place and offers "Show less".
4. **t3code** at `6c0626ae6` (open source; `apps/web/src/components/Sidebar.tsx`,
   `packages/client-runtime/src/state/threadList.ts`, _read in source_): separate shelves, each with its own remembered
   fold; 10 settled threads first, then pages of 25.
5. **dshfiles** (`workspace-nav/src/native/rows/Rows.tsx`, _read in source_): "pending interaction is primary and live
   activity outranks completion reminders".
6. **WAI-ARIA disclosure** (standard; [pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/), _documented_): a
   button, Enter and Space, `aria-expanded`.

## Findings

| Finding                                           | Who                              | How known                  | Constraint                               | notrecode today                            | Verdict                                                                    |
| ------------------------------------------------- | -------------------------------- | -------------------------- | ---------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------- |
| Waiting on its own folds, waiting on you does not | Buildkite                        | documented                 | the row must know which of the two it is | both drawn alike                           | Copy: a wake, background jobs or a spent quota folds; any other wait stays |
| What needs you comes first                        | Buildkite, Claude Code, dshfiles | documented, read in source | rows must not jump while watched         | busy ones first, then the latest           | Adapt: at work and needs you together, failed next                         |
| A folded group says how many it holds             | Claude Code, macOS               | documented                 | the count must be the drawn one          | "Show N finished"                          | Copy: "Show N waiting", the same button                                    |
| The fold is a disclosure button                   | WAI-ARIA                         | documented                 | 44 px on a phone                         | "Show N finished" is one                   | Copy                                                                       |
| The choice is remembered                          | Buildkite, t3code                | documented, read in source | one more stored list per row             | not for the finished ones                  | Skip for now: both lines should learn it together                          |
| A sleeping one stays in Working                   | Claude Code                      | documented                 | it hides which ones really work          | a waiting one is not in the Working number | Reject                                                                     |

## Skip

1. A setting for what folds: the line opens in one press, and a setting would be a second way to say the same thing.
2. One waiting group for the whole list: it takes a subagent away from the parent that explains it.

## Couldn't check

1. How Buildkite's collapsed groups look on a phone: no capture was taken.
2. How often a person opens the line: nothing measures it.
3. The visual council has not scored this line yet.

## What none of them do

A waiting subagent can have others at work below it. Folding it would hide work, so it folds only once nothing below it
works, failed or needs you.
