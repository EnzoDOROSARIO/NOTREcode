# Blind council 2026-12-06: six questions, one seat set each

The owner's six questions about notrecode were asked to a per-question blind council: each seat read a snapshot of the
repository renamed "Harness X" (no `AGENTS.md`, `.agents/`, `plans/`, artefacts or images), framed as a third-party
adoption review, read-only, at most 700 words, a score out of 10 and the five most valuable changes. The method is now
the [blind-council skill](../../.agents/skills/blind-council/SKILL.md). Answers are kept verbatim outside the repository
(`thread-410c9f/.tmp/owner-ux-2026-12-02/blind-perq/q<n>-<seat>.out`, prompts `p<n>.txt`); every claim was then checked
against main `wntxnksu` and folded into the plans below. This note is evidence, not a decision.

## Scores

| Question                                                     | GPT 6.2 Sol                          | Claude Opus 5.5                                     | DeepSeek 4.1 Flash            | Median of answers | Folded into                                                                                                                       |
| ------------------------------------------------------------ | ------------------------------------ | --------------------------------------------------- | ----------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Q1 Shipping too much, composability, registries              | 6.5 (high)                           | 6 (medium)                                          | failed: preamble only         | 6.25              | [composability §6](../../plans/work/composability.md#6-blind-council-2026-12-06-per-question-seats-verified)                      |
| Q2 Configurable and extensible, every hard-wired shell piece | 7 (high)                             | 6.5 (~70 %; ops 9, settings 7, web 7, CLI 5, TUI 3) | failed: preamble only         | 6.75              | [extensibility-gaps §5](../../plans/work/extensibility-gaps.md#5-blind-council-2026-12-06-every-hard-wired-shell-piece--its-seam) |
| Q3 Theming                                                   | 4 (high)                             | 5 (~75 %)                                           | 6 (web colour 8, full look 4) | 5                 | [themes-v2 §5](../../plans/work/themes-v2.md#5-blind-council-2026-12-06-per-question-seats-verified)                              |
| Q4 Portability                                               | 4 (high)                             | 5.5 (medium-high)                                   | 6 (high)                      | 5.5               | [portability §5](../../plans/work/portability.md#5-blind-council-2026-12-06-per-question-seats-verified)                          |
| Q5 Solo and multiplayer                                      | 6.5 (solo 7.5, multi 7, switching 5) | 6 (multi 8, solo 5)                                 | failed: empty                 | 6.25              | [solo-and-team §5](../../plans/work/solo-and-team.md#5-blind-council-2026-12-06-per-question-seats-verified)                      |
| Q6 Web UI quality vs Linear, Raycast, VS Code, Zed           | 6.5 (medium)                         | 6 (medium-low, no visual check)                     | failed: empty                 | 6.25              | [web-ui-quality](../../plans/work/web-ui-quality.md)                                                                              |

Flash answered 2 of 6 (and the separate image-gallery question); its four failures printed a preamble or nothing, so
the skill now retries a failed seat once and records the failure instead of reading silence as agreement.

## What the verification found

1. Most claims held. Wrong or stale ones were snapshot artefacts, not notrecode faults: "`plans/` missing" (Q1 Opus) and
   "theme screenshots absent" (Q4, all three seats): the snapshot strips `plans/` and `artifacts/` on purpose. A
   council report must name what the snapshot removed so the verifier discards these quickly.
2. Counts drift a little between seats and main (60 vs 64 default-on built-ins, 657 vs 788 px literals, 90 vs 110 focus
   rings): the plans record main's numbers.
3. New confirmed bugs beyond the first review: `config export --plugin` bundles every installed row
   (`plugins/config/src/service.ts:455`); profile export skips the secret scrub (`plugins/config/src/profiles.ts:641`);
   backups omit profiles (`packages/runtime/src/backup.ts:8-10`); the TUI attach path ignores a profile switch
   (`apps/cli/src/shared-server/thin-tui.ts`); a picked theme with its plugin off paints the default silently
   (`apps/web/src/web/theme-painter.ts:111-114`); the required `info` role paints nothing
   (`packages/design/src/theme.ts:27`); review's split diff places an added line in the old column
   (`plugins/reviews/src/ui/review.ts:478,763-764`, by reading).
4. One "defect" was a borrowed pattern: the palette's Tab-to-ask (Q6 Sol) is Raycast's own Tab → Ask AI; kept.
5. Seats agreed across questions on three themes: build-time tables privilege first-party code (Q1, Q2, Q3), defaults
   live in code instead of the distribution or profile (Q1, Q5), and the shell holds pieces a plugin cannot reach (Q2,
   Q6). Each has a slice in the plans above.

## Method notes

1. Opus runs through `claude -p` with the prompt on stdin, not as an argument (the lead's rule for this council).
2. Seats wrote absolute scratch paths into links; strip them before quoting.
3. Opus asked to leave read-only mode (run a build, a round-trip test) in three answers; the prompt now says the
   verifier, not the seat, runs things.
