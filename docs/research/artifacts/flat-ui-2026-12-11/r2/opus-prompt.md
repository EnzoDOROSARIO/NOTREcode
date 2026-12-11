# Opus seat, round 2 — flat UI (u1-design-pass)

A visual council needs its Opus seat. Start it read-only (Claude Opus 5.5), attach every image below in this order
(real files), save the answer verbatim as `seat-opus-r2.md` in this folder, then record it:

```sh
R=/Users/astahmer/dev/maocode-threads/agent-web-ux-u1-design/docs/research/artifacts/flat-ui-2026-12-11/r2
bash ~/dev/maocode-threads/lead-tools/briefs/council-round.sh add $R/round-r2.json claude-opus-5-5 claude $R/seat-opus-r2.md \
  $R/pair1-a.png $R/pair1-b.png $R/pair2-a.png $R/pair2-b.png $R/pair3-a.png $R/pair3-b.png \
  $R/ours-thread-dark-1280.png $R/ours-ask-390.png $R/ours-work-390.png
COUNCIL_REPO=/Users/astahmer/dev/maocode-threads/agent-web-ux-u1-design bash ~/dev/maocode-threads/lead-tools/briefs/council-round.sh median $R/round-r2.json
```

Flash ×2 are already recorded: mathias MEDIAN 8.05, alex MEDIAN 8.2 (round 1 median 7.75).

## Images, in order

1. `pair1-a.png` — REFERENCE A (DSH Start thread dialog), not ours
2. `pair1-b.png` — OURS S1, the Ask card at 1280
3. `pair2-a.png` — OURS S2, Workstreams list at 1280
4. `pair2-b.png` — REFERENCE B (DSH Capabilities table), not ours
5. `pair3-a.png` — REFERENCE C (DSH jj panel), not ours
6. `pair3-b.png` — OURS S3, UI kit overview at 1280
7. `ours-thread-dark-1280.png` — OURS S4, thread at 1280 dark
8. `ours-ask-390.png` — OURS S5, Ask card on a phone
9. `ours-work-390.png` — OURS S6, Workstreams on a phone

## Seat prompt (send verbatim)

The content of `prompt.md` in this folder.
