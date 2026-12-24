---
work: plan
id: f7wst3aq
workstream: rcjhw814
short: Fleetrepeats
audience: internal
---

# Programs the fleet starts again for nothing (2026-12-24)

Owner's ask k440whh8. Two 15-second samples of every program started on cachyos and m1, and one day of ended test runs.
"Calculated" and "read" say where a number was not measured. The server's own repeats are in [repeated-work.md](repeated-work.md).

- [x] The list of a host's runs (`test:remote -- ls`) is one program instead of about nine for each run ^f7sts2kd
- [x] A checkout that has not rebased is answered by main's newest host script: old versions were 45 % of the starts on cachyos and 35 % on m1. Scripts already on a host lack it, so today's old ones go only as their checkouts rebase ^f7hnd4vr
- [x] The process that serves a queue goes through the kept runs once a look, not six times ^f7drn5xe
- [x] A `sleep` in a shipped shell script is red until it is counted with its reason (`shellSleeps`) ^f7grd6mz

Left, largest first (ask k440whh8). A host is one of cachyos and m1.

- [ ] Runs wait far longer than they run: about 494 h queued for 52 h run in a day, summed over runs. Which part is a full host and which is a rule of the queue is not known ^f7qwt7hb
- [ ] From the files being there to the first test file: 2.5 h a day for unit runs, 2 h for system runs; p50 2 to 8 s, the worst system run 186 s ^f7fst8jc
- [ ] A slow test start in three files: `claude-live` 1.4 h, `web-traffic-budget` 0.7 h, `serve-takeover` 0.6 h of host time a day ^f7srw9nd
- [ ] Two typechecks in one lane wait for each other: 85 of 489 waited, about 0.9 h a day (calculated) ^f7typ2qe
- [ ] Each keeper on the Mac lists every process with its start time at most once a second: 34 keepers, 0.05 to 0.2 of a core (calculated) ^f7kpr3wf
- [ ] A gate's own loops (`land-git.sh`, `give-way.sh`, `gate-clock.sh`) start 1 to 5 programs a second while it runs (read, not measured) ^f7gat4xg
- [ ] A fleet job that waits (`fj wait`) starts two programs a second; one job ran when it was looked at ^f7fjw5yh

Resume here: the first row, by splitting the queued hours into "no room" and "held by a rule".
