# How should one machine of a fleet open, and how are its tools updated?

An opened machine reads in two columns: what needs a person and what it does now on the left, settings and facts on the
right. An update is a plan first, as in Terraform: one confirm starts exactly the plan on the screen, and the plan, its
progress and its result take the place of the tools list.

Owner, 2026-12-27: "given all the stuff we added little by little in the fleet expanded item tho; we need to improve it a
lot and make it coherent […] we will need a way to update all (for 1 item in the fleet or in the whole fleet, 2 distincts
actions) tools". The orchestrator chose the two columns among three drawings (mail 04f1fa36).

## References

_Named by the seats from memory; no page was opened for this note._

1. **Terraform**: a saved plan is what gets applied, and a stale one is refused.
2. **GitHub Actions**: each step has its state, its log opens in place, failed jobs run again on their own.
3. **Tailscale, Machines**: a compact row, "last seen", details in place.
4. **Homebrew**: `old → new`, and pinned packages named as such.
5. **VS Code, extensions**: updating one and updating all are separate actions, each where its scope is.
6. **Home Assistant**: a device that is away keeps its last values.

## Council

Neutral questions first (Opus, Flash), then the drawings (`council fleet-opened-machine`): opened machine 7 and 8.5, update
flow 5 and 6 out of 10.

| Finding                                                   | Who   | Verdict                                                                                                                          |
| --------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------- |
| A confirm must hold for the versions on the screen        | both  | Built: the plan has an id; when it changed since, nothing starts and the new plan is shown                                       |
| Space that runs out halfway                               | both  | Built: the plan is refused with the space that is missing, read again before each step                                           |
| A busy machine inside "update every machine"              | both  | Built: named in the plan, left out of the count, read again at its turn and skipped                                              |
| New work arriving during an update                        | Opus  | Built: the machine takes none from the moment its update waits                                                                   |
| A lost connection reads as a failure                      | Opus  | Built: "checking again"; the machine is read before anything is said, also after a restart                                       |
| Nix holds one tool, the rest is Homebrew                  | Opus  | Built: decided per tool, by where the program that answers comes from                                                            |
| Disk is no tool                                           | Opus  | Half: the closed row counts it apart, "Low disk" is its status; the line stays in the list, which the owner called "mostly fine" |
| The dot beside a coloured status word says the same twice | Astra | Rejected: a phone's row and the status bar are scanned by the dot                                                                |

## Real screens

Three rounds by Opus alone, so no council by the rule of two providers: 6.5, 7, 7 out of 10, under the bar of 8. From the
third round on, the closed list was scored apart (desktop 7, phone 6), because this change does not touch its layout. What
the third round adopted was built after its score.

| Finding                                              | Verdict                                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The plan confirms on a low disk as if it were safe   | Built: it says so, gives the command that lists what can go, and the button says "anyway"              |
| A machine low on disk is called "Ready"              | Built: "Low disk" is its status; the line under its name counts only the tools                         |
| The question before Forget reads like a log          | Built: "Forget …? Its note goes too."                                                                  |
| "Stop after this one" on the last tool               | Built: shown only while another tool waits                                                             |
| The test run an update waits for has no name         | Rejected: the fleet knows only that its folder is in use                                               |
| A tool's step covers the settings beside it          | Rejected: the owner called the tools part "mostly fine"                                                |
| The other warnings are hidden while an update runs   | Rejected: the plan, its progress and its result take the list's place, and the list is back at the end |
| "Update all…" promises more than one of two          | Rejected: the owner's words; the plan and its button carry the count                                   |
| Closed rows are tall on a phone, meters in two lines | Open: three columns are an earlier decision; folding the meters into the opened row is an option       |

## Limits

1. The machine NOTREcode runs on is shown and not updated: an update there could replace what the server itself runs on.
2. A landing that starts while a machine is updated is not held back: the landing queue does not ask the fleet.
3. A missing tool is a step for the person, never an install.
