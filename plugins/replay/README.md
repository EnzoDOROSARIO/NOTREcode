# Replay

Record a terminal session to a `.notrereplay` and play one back offline, with no kernel, socket or file reached.
`packages/replay` is the archive library (codec, capture, scrub, scheduler); this plugin is the feature on top of it.

## Commands

1. `notre replay record [--out <file>] [--color <depth>] [--mouse]`: runs the full-screen TUI with every call, answer,
   input and frame captured, and writes the archive when the person quits (default
   `<home>/replays/<timestamp>.notrereplay`). A field no projector names is dropped and reported as a gap.
2. `notre replay play <file> [--color <depth>] [--frame-ms <ms>]`: draws the recorded frames full screen with
   play/pause (space), step (← →), jump (home/end) and quit (q). It boots nothing: every answer comes from the file.

## What the plugin owns

1. `src/tui/scene.ts`: the operations a TUI session calls (what a recording decodes through) and the projectors a
   capture writes through. A new TUI call is added here, with its projector, or it records as a gap.
2. `src/cli/replay.ts`: the two `cli` rows of the manifest, the file and the messages.

## What the shells still hold

The TUI loop, its frames and its raw terminal are `apps/tui` and `apps/cli` code, which a plugin may not import. The CLI
provides them through `TuiReplayHost` (`@notrecode/cli-plugin`): `record` runs the TUI recorded, `play` opens the player.
The recorder, player and viewer stay in `apps/tui/src/replay/`, and the offline web player (`?replay`) in
`apps/web/src/web/replay/`, until the TUI and web contribution seams let them move here.
