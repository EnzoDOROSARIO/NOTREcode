---
readme: plugins/replay/README.md
---

Record a terminal session to a `.notrereplay` file and play it back offline. `notre replay record` runs the full-screen
TUI with every call, answer, input and frame captured, scrubbed by the scene's projectors; `notre replay play <file>`
draws the recorded frames full screen and answers every call from the file, so playing a recording reaches no kernel,
socket or file. The plugin is on by default and costs nothing until someone records or plays a session.

## Use cases

1. **Show a bug exactly as it happened**: record the TUI session that went wrong and send the file; the other person plays it on their own terminal with no server and no account.
2. **Demo the terminal UI without a live model**: record one good session, then play it back with play/pause, step and jump as often as needed.
3. **Keep a reproduction next to a fix**: a recording replays the same frames on every machine, so a regression shows up as a different last frame.

## Key settings

The plugin has no settings: `notre replay record --out <file>` picks where the recording goes (default `<home>/replays/<timestamp>.notrereplay`), and `--color` and `--frame-ms` tune playback.
