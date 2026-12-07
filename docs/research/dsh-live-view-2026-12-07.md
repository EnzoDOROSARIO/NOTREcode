# How should maocode show a DSH session live, read only, as one of its threads?

Owner, 2026-12-07: daily-drive maocode while still seeing DSH sessions, including the one he is talking in, inside
maocode. Before this, the `sessions` plugin indexed DSH's projection cache for search only (`dsh` source, 2026-12-07
08:07) and refused to import it. Decision row: [dsh-gap](../../plans/work/dsh-gap-2026-12-04.md#decision-dsh-sessions-read-live-as-read-only-threads-decided-owner-2026-12-07).

## 1. DSH's storage, studied read-only

Seen on this Mac (DSH 0.2.2-rc.2, 5 497 cached sessions), nothing written:

1. `~/.dsh/storages/session_projcache/sessions/<id>.json` (version 7, format 4): `identity` (`createdAt`, `cwd`) and one
   `rows.<projection>` per projection (`{ ver, seq, val }`): `title`, `workingDirectory`, `turnBoundary`
   (`openTurnStartSeq` is a number while a turn runs, `null` after), `sessionStats` (`turns`, `steps`, timings),
   `turnOutline` (each turn's prompt and answer clipped to ~50 characters), and ~20 more. 1 300 files are `session-<uuid>`
   (threads), 3 400 are `<uuid>` (subagents, which DSH lists under their parent). DSH rewrites a session's file on every
   event: the outline alone cannot draw a thread.
2. `~/.dsh/sessions/<folder slug>/<id>/session.v4.jsonl.zstd` beside an empty `session.lock`: the event log. One JSON
   event per line (`{ type, seq, time, data }`), ~35 types; a 25.7 MB log of the owner's lead thread decompresses to
   79 MB / 46 941 lines: `assistant/message` 6 384, `tool/result` 6 325, `tool/call` 6 326 (duplicates the call parts),
   `job/*` 9 567, `user/message` 1 456, `step/*` 12 795, `turn/*` 1 083, `compaction/*` 51. A `user/message` carries
   `source.kind`: `user` (118, typed by a person), `agent-message` (275, relayed from another agent) and injected context
   (`time-context` 428, `runtime-context`, `agent-instructions`, `skill-catalog`, `subagent-settled`, `tool-jobs`, …),
   which DSH's thread view does not draw.
3. The log is appended as one zstd frame per write: 23 936 frames in that file. Node's `zlib.zstdDecompressSync`
   stops after the first frame, Node 24's `DecompressionStream` has no `zstd`, and `node:zlib` is banned in plugin code.

Measured on this Mac (Apple M4, load ~25), the 25.7 MB log:

| Read                                                     |                              Time |
| -------------------------------------------------------- | --------------------------------: |
| `fzstd` 0.1.1 (pure JS, MIT, 65 KB) on the whole file    |                          8 819 ms |
| `fzstd` frame by frame, every frame                      |                          5 289 ms |
| walk frame and block headers only (`dsh/frames.ts`)      |                              7 ms |
| decode the last frames until 100 messages (`dsh/log.ts`) | 225 ms (192 frames, 116 messages) |

Verdict: **adopt** `fzstd` for decompression, **build** the frame walker so an open decodes the tail only.

## 2. References

| Product                         | What it does for "another tool's session, here, read only"                                                                                                                                                                                    | Seen how                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| DSH's own thread view and list  | The thread: prompts as bubbles, a step's work folded as "Worked for 21s", answers as prose, the composer and a meter line (`550 turns · 6440 steps`). The list: sections with counts, two-line rows (state glyph, title, age; host or model). | Live GUI at 1280 and 390 (`apps/web/artifacts/r68-dsh/dsh-*.png`) |
| GitHub, a locked conversation   | The timeline stays; the comment box is replaced by one line saying why and what to do.                                                                                                                                                        | _(recall)_                                                        |
| Google Docs "View only"         | A quiet bar where editing would be, with the way to ask for more.                                                                                                                                                                             | _(recall)_                                                        |
| Slack Connect / shared channels | Another organisation's channel lists beside your own, marked by a group, opened in the same view.                                                                                                                                             | _(recall)_                                                        |
| maocode's own "View only" line  | A guest viewer's composer place: eye icon, quiet words, the card's height and radius.                                                                                                                                                         | `thread-panel-part.ts` `viewOnly`                                 |

| Element                 | Best                                              | maocode before                       | Verdict                                                                                  |
| ----------------------- | ------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------- |
| Where DSH sessions list | Slack's grouped external channels, DSH's sections | none (search only)                   | copy: a "DSH" group under the list, the list's own section head and two-line row         |
| Thread body             | DSH's thread view                                 | maocode's timeline already copies it | copy by mapping: DSH steps become agent messages stamped as runs, so the same folds draw |
| Composer place          | GitHub locked conversation, Docs View only        | `viewOnly` for guests                | adapt: the same line, "Read-only DSH session · Open in DSH"                              |
| Meter                   | DSH's meter                                       | maocode's, counting maocode runs (0) | adapt: DSH's own turns and steps                                                         |
| Live                    | DSH itself (events)                               | `messages.watch`                     | file events on the log's folder, coalesced 150 ms, only appended bytes read              |

None of them: reading a log another process appends without a lock, and the owner's live session in two harnesses.

## 3. Visual council

Pairs (names shuffled for the seats): desktop `a-1280` = maocode, `b-1280` = DSH; phone `a-390` = DSH list,
`b-390` = maocode list, `c-390` = maocode thread. Seats through the official CLIs, read-only, prompt in
`.tmp` (232 words, no mention of maocode): GPT 6.2 Sol (`codex exec`), DeepSeek 4.1 Flash (`flash-seat.sh`, pixels),
Claude Opus 5.5 (`claude -p`, the "Claude A" profile).

Scores of maocode's side (the reference's side in brackets), overall /10:

| Round | What changed before it                                                                                      | Desktop: Sol · Flash · Opus → median                                                                              | Phone list: Sol · Flash · Opus → median                                            |
| ----- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1     | first build                                                                                                 | 6.4 · 9.0 · 5.5 → **6.4** (DSH 7.6 · 7.6 · 7.5)                                                                   | 6.0 · 5.5 · 5.5 → **5.5** (DSH 7.6 · 8.7 · 7.0)                                    |
| 2     | DSH group right under the rows (it was bottom-anchored with an empty gap); a solid working dot              | 7.5 · — · 6.0 → 6.75                                                                                              | 8.2 · — · 7.0 → 7.6                                                                |
| 3     | a header chip with the live state                                                                           | 8.4 · — · 6.0 → 7.2                                                                                               | 8.3 · — · 7.0 → 7.65                                                               |
| 4     | the empty Context column filled with a "DSH session" card; the chip moved above the read-only line          | 7.3 · — · 6.4 → 6.85                                                                                              | ⚠ 6.4 · — · 4.0: the capture had no rows yet (my script did not wait); not counted |
| 5     | the phone capture waits for the rows; the card's line fills the phone's context strip (it was an empty box) | 8.0 · 8.0 · 6.5 → **8.0**                                                                                         | 8.2 · 7.4 · 6.5 → 7.4                                                              |
| 6     | the working state and the read-only line merged into one line that wraps between phrases                    | ⚠ 4.6 · — · 2.5: the capture matched "DSH is working" in a list tooltip and shot an unpainted thread; not counted | 8.0 · — · 6.5                                                                      |
| 7     | the same build, the desktop capture waiting for the timeline                                                | 8.0 · 8.5 · 6.5 → **8.0**                                                                                         | 8.0 · 8.2¹ · 6.5 → **8.0**                                                         |

¹ Flash's round-7 text maps the phone pair backwards: it scores "the full-width list" 8.2 and "the drawer" 7.6 but labels
them a and b in the other order; the full-width list is maocode's (`b-390`), so its 8.2 is maocode's score. Read either
way, Sol and Opus put maocode's phone list ahead of or level with DSH's drawer in rounds 5–7.

Flash answered nothing in rounds 2–4 (its reasoning spent the token budget on five images; `--describe` failed the same
way); with four images on the `opencode-go-alex` alias it answered from round 5.

What every seat asked for and was done: the group directly under the list, a legible live state, a filled Context column,
one line instead of two stacked bars. Asked for and left, with the reason (each is the shell's, the same on every maocode
thread, not this view's):

1. The turn navigator floats over the text column on hover (`thread.rail`).
2. The page has no title header on desktop; the title is the tab's (the shell's header decision).
3. Phone chrome: the tab strip and the "Layout · Update" bar on a 390 px page.
4. The Context column's width when it holds one card.
5. Every message repeats its time and actions row on a phone.
6. The agent label reads "dsh": the timeline names a non-default author by its id (`agent:dsh`); naming it "DSH" needs a
   `participants.resolve` contribution, a later slice.
