# NOTREcode

Our coding harness. Every part is a plugin — yours to swap.

NOTREcode runs coding agents in threads you can open from the terminal, the browser or a TUI. The agent loop, storage,
the CLI commands and every panel of the web UI are plugins on the same public API as anything you write.

![A thread in the web UI: the thread list on the left, the agent's edit to src/client.ts shown as a diff inside its tool card, the context column on the right and the composer below](docs/assets/readme-hero.png)

## Install

macOS or Linux. The installer checks the release's `SHA256SUMS`, puts `mao` in `~/.local/bin`, never uses sudo and never
edits your shell profile.

```sh
curl -fsSL https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.sh | sh
```

Windows: [docs/start/windows.md](docs/start/windows.md).

## First run

```sh
mao setup      # guided: trust the project, connect an account, pick a model
mao serve      # the web UI and the server your other devices connect to
mao --help     # everyday commands; `mao --help --all` lists every one
```

Pass `--help` to a command group to see its commands. An unknown command gets a suggestion. The
[quick start](docs/start/quick-start.md) walks from install to a first answer and a second device.

## What you can do

1. **Use the subscriptions you already have.** Claude Code, Codex, OpenCode and Copilot run through their official
   CLIs, with several accounts per provider; API keys work too.
2. **Work in threads from anywhere.** The same thread opens in the CLI, the web UI (phone included) and the TUI.
3. **Swap any part.** Every behavior is an operation plugins can replace, guard, decorate or observe; turn off any
   plugin and NOTREcode still runs.
4. **Get every capability on every channel.** One declaration makes an operation a CLI command, an agent tool, an MCP
   tool and a web palette action.
5. **Run agents on other machines.** Add a server or a fleet worker over SSH or Tailscale and send work to it.
6. **Keep long work alive.** Runs are journaled: they survive a crash or a closed laptop and resume without repeating
   side effects.
7. **Give each agent its own workspace.** A thread can get its own Jujutsu workspace, so parallel agents never edit the
   same checkout.

## Screens

![Four panels side by side: an agent's question with three options to pick from, a card of three subagents that all succeeded, the Usage panel with token and request totals, and the VCS graph showing a change with its two changed files](docs/assets/readme-panels.png)

![The same thread in three themes: Light, the dark Ember theme and the animated Koi pond theme](docs/assets/readme-themes.png)

<img src="docs/assets/readme-phone.png" width="260" alt="The same thread on a 390 px phone screen: the agent's answer, the folded context and the composer">

## Learn more

1. [What you can do](docs/guide/what-you-can-do.md) — a tour, one task at a time.
2. [Concepts](docs/start/concepts.md) — threads, runs, operations, plugins.
3. [Write a plugin](docs/guide/plugin-author.md) and the [plugin catalog](docs/catalog/README.md).
4. [PRINCIPLES.md](PRINCIPLES.md) — the rules every change follows; [VISION.md](VISION.md) — every capability with its
   status; [plans/](plans/README.md) — decisions.
5. [COMPARISON.md](COMPARISON.md) — what other harnesses do that we do not, and the reverse.
6. [CONTRIBUTING.md](CONTRIBUTING.md) — working from a checkout, checks and CI.

## License

[MIT](LICENSE)
