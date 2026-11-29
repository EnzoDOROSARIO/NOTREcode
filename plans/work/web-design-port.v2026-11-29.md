# Web design port — port the behaviour, not the stack

> Versioned 2026-11-29 from the lead thread's working copy (`plans/web-design-port.md`). The upstream PR reference and
> the audit base are kept; local checkout paths and executor assignments are dropped. This is a source-based gap
> analysis, not a runtime measurement.

Status: `CANDIDATE` — the surface decisions below are the finding; each `W` chunk is one executor slot, and none is
approved by landing this file. Design changes follow [apps/web/DESIGN.md](../../apps/web/DESIGN.md) and
[apps/web/README.md](../../apps/web/README.md#styling-a-view); [plans/30](30-effect-ui.md) owns the shell migration, not
this file.

## Baseline and scope

Make day-to-day work outside Settings feel like one calm, dense instrument: visible attention, obvious next action,
thread-sized layout. Port behaviour and visual grammar, not the reference stack. Settings is the regression control,
not a redesign target. No new operations, settings or data model in this batch.

Evidence: dshfiles PR 271, head `5a2e93e31d7c`, base/merge base `bcf48109b718` — full description, zero comments or
reviews; the GitHub diff returned HTTP 406 (>300 files), so the head was fetched and the complete local three-dot diff
(2,096 paths / 7,080 hunks / 192,678 lines) was inventoried in full, design hunks examined by area. PR evidence is not
maocode evidence. Maocode baseline: fetched `main@origin` at `jj:41ff09903749` (no relevant web/design source delta from
the initial `jj:58d4a5cc71ce`). No live measurement or test run is claimed.

What the PR changes, by area:

1. **System:** warmer, more distinct surface steps; four jobs for colour (attention, result, identity, data); neutral
   checked/selected controls; selection wash plus a non-colour cue. Needs you = indigo diamond; Failed = red cross;
   Ready = unseen result, green dot; Done = muted check; Working = ink ring. Separate health dot. Theme identity stores
   a slot, not hex. AA ink across washes, 3:1 field/focus cues, one duration grammar.
2. **Layout and kit:** destination mark + title + one action; 880 px list lane, wider data when needed (720 px forms);
   quiet rows, one kit menu, consistent key hints; 32 px controls with 44 px touch seats, coarse-pointer type 15/13 px;
   one phone-shell rule including landscape; compact phone navigation with one Back/Cancel. No zero-count badges, no
   stacked title bars, no ornamental tiles.
3. **Daily loop:** one state/menu grammar; Failed survives read; title survives hover; compact header and one overflow.
   Unclipped menus; inspection separate from "use model"; palette fills the phone viewport; one fold/summary/failure
   with one recovery; live work docks with the composer and child rows name model, outcome and parent when known.
4. **Attention and destinations:** real options and evidence below the summary; direct confirmed Land including phone,
   owned diffs only, inline outcome; activate/resize/restore reveal; grouped settings rows with advanced fields folded
   and one reconnect strip that retains content; kit pages lose zero chips, extra actions and raw ids.
5. **Process and checks:** fixed scratch captures (desktop + 390 WebKit, light/dark), keyboard and off-happy-path pass,
   fail-first revisions; ratchet copy and token drift, summaries ≤160 chars with details preserved. The PR reports
   smaller lazy boot and faster phone switching on its own targets, not maocode targets.

## Surface decisions

Target paths are maocode repo-relative; `W` ids are executable scope, not feature-parity promises.

| Surface | Before (maocode evidence) | Decision |
| --- | --- | --- |
| Foundations | `packages/design/src/{tokens,preset}.ts`: graphite/contrast/warm, distinct semantic roles, width-only `phone`; existing contrast tests | **Adapt** stronger field/selection edges and pane conditions, neutral control-on where adopted; do not repaint Settings or replace the brand. W1–W5. |
| Shell and rail | `main.ts` app controls, sidebar view, connection dot: one dot at rail foot or in drawer; dock already movable | **Replicate** one visible connection state outside nav; **adapt** the existing rail/routes/drawer with focus return; **skip** the reference root-tab map, permanent status bar and host probe. W6. |
| Dock tabs and plugin panes | `packages/docklayout`: movable per-instance panels, desktop id focus model | **Adapt** selected tab fully visible, stable keyboard/Back target; **defer** the coarse-landscape breakpoint until shell and dock share one CSS/JS predicate; don't copy the reference dock library or storage. W7. |
| Threads and sidebar | thread-list component: raw running/waiting chip, title plus several trailing bits, actionable menu | **Adapt** one ink/status seat plus row wash, title and overflow never collide, hover/time stays still; preserve grouping, archive/restore semantics, typed URL state and paging; **defer** durable Failed/Ready across reload (live `AgentEvent` has no durable outcome). W5, W8. |
| Thread header | thread panel header: model, context, budget, goal, branches, wake, commands, status; phone hides state words | **Adapt** name the title once, keep the model/context slot, phone shows readable Needs you/Failed with 44 px controls; group header-owned utilities; **skip** pin/snooze/Land duplication without shared native commands. W9. |
| Composer | separate busy seats, mention mount before the form, existing draft-echo/IME handling | **Replicate** a stable Send/Stop seat, touch options above the keyboard, an opaque unclipped layer; **skip** new access persistence and a live-work dock until one authoritative child view exists. W10. |

## Chunk map (one slot each)

| W | Scope |
| --- | --- |
| W1 | Write the workbench design contract |
| W2 | Teach comparable scratch captures (desktop + 390, light/dark) |
| W3 | Ratchet visible copy and pane-style drift |
| W4 | Add field, selection and pane tokens |
| W5 | Share one status vocabulary and glyph seat |
| W6 | Make connection and focus visible in the shell |
| W7 | Keep selected dock tabs in view |
| W8 | Give thread rows one stable grid |
| W9 | Uncrowd the thread header |
| W10 | Seat composer actions, keep mentions above the keyboard |
| W11 | Keep earlier messages in their own thread |
| W12 | Make timeline work rows quiet and readable |
| W13 | Make phone command search fill the visible screen |
| W14 | Put inbox decisions before notification detail |
| W15 | Surface Integrate only for owned work |
| W16 | Give Backlog a calm page and a narrow board |
| W17 | Keep review paths and comments inside narrow panes |
| W18 | Make process lists quiet until action is needed |

Ownership rule: exactly one order owns each source file (W6 alone edits `main.ts`; W7 dock view/update; W9 header; W10
composer; W11 host thread state; W12 timeline render; W13 palette body/frame; W4 token data; W5 the shared status
module — consumers import only). Stop on another in-flight order's matching path; never solve it with an overlap.

## Skills and principles

Use `emil-design-eng` for interaction polish, `unslop` for direction, `break-ui` for worst-case data, `mobile-native`
for the phone shell, and `animate`/`remove-animations` only where motion is decided. Every `W` chunk ships its
failing-first test and, for visual changes, refreshed screenshots (desktop + phone) per golden rule 9.
