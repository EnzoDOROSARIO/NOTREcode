# NOTREcode CLI 0.2.0

You can now answer questions, review changes and follow an agent’s progress without leaving the thread. On a phone, the bottom bar puts Threads, Inbox, PRs and Search within reach. Hold New for shortcuts or rearrange the bar in Settings → Page regions.

<!-- Covers cli-v0.1.0 through e4ba541b6e96 on 2026-12-27. Add tonight’s landed changes here before tagging. -->

## Conversations and reviews

- The row above the message box shows what needs your answer, what’s running and what’s queued. Open it to stop, resume or jump to a task.
- Answer several questions together. Compare before and after pictures right over your thread, then return to the same spot.
- See whether the server received a message. You can resend after a disconnect without posting twice, take back a message or reorder and pause the queue.
- “Since you left” marks your reading position. Choose whether sending takes you to the new message or keeps you where you were. Saving a picture keeps the thread open.
- Drafts follow you between devices. The composer grows to half the chat height, and ⌘Z restores a picture you removed.
- Find Files, checkpoints and other thread views under ⋯ → Views. Each subagent opens as its own thread and can send you questions.
- Open a pull request on GitHub or start a draft about it from the PRs page. On a phone, hold a command palette result to see its actions.
- In the terminal, open `/inbox` and press Enter to visit a thread or `r` to mark it read. On a review card, Ctrl+1 accepts, Ctrl+2 requests changes and Ctrl+3 rejects.

## Agents and permissions

- Choose the approval mode before your first message or change it in the composer. Thread and project choices survive restarts, including for Claude Code and Codex.
- Compare an agent’s requested permissions with its current ones before granting access. Making a thread read-only also stops writes from subagents already running.
- See which account is waiting for a reset and when work will resume. A turn can continue with another account you listed. If its model or account disappears, automations pause until you choose a replacement.
- Stop ends the current step. Background commands keep running until you stop them individually or use Force stop, which lists what it will end.

## Projects, machines and runs

- Start or link a thread from a task, share it with a coworker, or start several backlog items together. The board tracks follow-up work through landing.
- Answer questions and change approvals on a paired machine. Threads catch up after it reconnects. Fleet shows when readings are stale, lets you pause a machine and sets the hours it can work.
- Tests start on an available machine and stream output back. Ctrl-C stops the remote run. A queued job shows how many are ahead of it.
- Use one landing queue across repositories. Keep a pull request’s commits and merge resolutions, see why a change was refused, and requeue or drop it.
- A run can resume at its next step after a restart. Disabling an unrelated plugin no longer breaks it.
- Discover plugins from multiple HTTPS catalogs or GitHub. Local plugin edits reload dependent plugins together and roll back if a save fails.
- If a thread’s workspace was removed, the graph identifies the project it’s showing and disables actions that could change it.

## Commands worth trying

- Use `notre serve status`, `notre serve stop` or `notre serve stop --drain`. Source checkouts reload on save by default. Pass `--no-hot` to opt out.
- Diagnose a stall with `notre traces stops`. Find costly or repeated requests with `notre analytics statements`, `notre analytics repeats` and `notre analytics operations --last 24h`.
- Check account limits and resets with `notre accounts list --brief`. For duplicate Claude Code usage, run `notre usage check`, then `notre usage correct --apply`. Add `--put-back` to undo the correction.
- Inspect work with `notre landing queue --brief`, `notre landing refused`, `notre branch-map` and `notre agent children --live`. Use `notre fleet hours`, `pause` and `resume` to control availability.
- Add `--help` after a command to read its help without running it. For development, `nix develop path:tooling/nix` provides pinned Node and pnpm plus jj.
- Use `notre accounts guard-hook trust` and `notre accounts guard-hook revoke` to manage the Codex guard hook. The experimental `notre cloud sessions` command is off by default.

## Moving from 0.1.0

- `workspaces.integrate` is no longer offered to agents or to the CLI. Use `notre landing enqueue --thread <id>`;
  the operation stays internal.
- Agent tool ids moved under `federation.*`: `federation.agents.share`, `federation.agents.remote.*`,
  `federation.events.watch` and `federation.installation.info`. Allowlists, presets and MCP configs that name the
  old ids must change; the `notre agents share`, `notre agents remote …` and `notre installation info` commands are
  the same.
- `tui.pairing` is now `tui-mcp.pairing`. Rename it in your config.
- `agent-loop.defaultModel` is now `agent-loop.modelRoute`. A saved `defaultModel` still reads as that route, so
  there is nothing to do.
- Paired servers moved from `web-app.servers` and `web-app.serverThreads` to `paired-servers.servers` and
  `paired-servers.serverThreads`. An installation config is migrated once on load and the old file is kept as
  `config.json.before-paired-servers.bak`.
- The `codemode` tools are now `codemode.run` and `codemode.api`. Agent allowlists and budgets must name them.
- The setting `tracing.stops.nameBlockedCall` is gone. `notre traces stops` names the blocked call without it;
  remove it from any config that still holds it.
- `LANDQ_HOLD_ON_RED` is no longer read. Set `hold_on_red` in `landq.conf` (or `setup-lander.sh --queue
  --hold-on-red`).
- `tooling/land-line/land-line.sh` is replaced by `landq.sh stage <tip> <bookmark>`.
- Five views left the web UI: Activity, Subagents, Reviews, Subscriptions and Goals. A thread's cards and its ⋯ ›
  Views replace them; `notre activity` and the terminal's activity screen still list the timeline.
- An agent can no longer choose or remove a profile, switch the approvals off, restore a backup or answer an
  approval for you; it asks you to do it and prints the command.
- A script, agent or MCP client that calls an operation which changes access must now pass `confirm: true` (an
  account copy, a revoked share or capability, a trusted device, a declined drop, a cancelled invitation, a land of
  a swarm step). The `notre` commands and the web UI work as before.
- The trace store keeps the newest 5000 spans instead of 20000. Raise it with
  `plugins.builtin.tracing.config.store.maxSpans`.

- If you maintain a client, follow the cursors returned by message and tool listings. Message pages also have a byte budget.
- Backups now include archived runs, steps and usage. Settled records older than 30 days move into compressed segments and are pruned from the database after a verified backup.

### For administrators

You can tune concurrent turns (`runs.maxRunningTurns`), database readers (`storage.sqlite.readers`), event batching (`events.batchMs`), write frequency (`store.writeIntervalMillis`), forced shutdown (`web.forceStopAfter`), context compaction (`agent-loop.compaction.thresholds`) and model timeouts (`models.streamTimeouts`).

Use `landq.sh share` to move the shared queue. The new `landq.conf` options include `base`, `spare`, `delete_landed_jj` and `land_scripts`.

## Release checks

On Linux, we built the Node bundle with the web UI, checked that `--version` reported 0.2.0 and opened `--help`. With a fresh home, `notre serve --port 0` printed a local address and exited successfully on both SIGTERM and SIGINT.

We did not test an upgrade from 0.1.0, compile or run the four standalone binaries, or exercise signing, attestations, publishing or the download mirror in this check.
