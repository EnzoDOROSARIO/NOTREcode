# @notrecode/cloud-sessions

`cloud.preview` says what starting a Codex cloud or Claude Code cloud session from a folder would do, before anything is started: the commit it would work on, what would leave this machine, which accounts have a plan the provider lists, and what each official CLI can do. **It starts nothing, uploads nothing and asks no provider anything.**

An experiment, **off by default**: `notre plugins enable cloud-sessions`. Starting a session is not built yet ([plan](../../plans/work/cloud-sessions.md)), and nothing here was tried against the real services.

## Operations

| Operation       | Kind  | Exposed                     | Notes                                                                                                                                             |
| --------------- | ----- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cloud.preview` | query | tool, MCP, `notre`, palette | `path` (default: the thread's workspace), `provider` (`codex` or `claude`, default both) → `{ code, providers }`; fails with `CloudPreviewFailed` |

## What it reads

1. The folder through `git`, because both CLIs do. "On the remote" means at the last fetch: nothing is fetched. A jj workspace git cannot see is refused with the folder to pass instead.
2. Files and branches by name only. A name like `.env`, `server.pem` or `prod.tfvars` is flagged; no content is read. A key deleted in an older commit is not looked for, and the answer says so.
3. The address of `origin` as host and repository, without the user name or token it may hold.
4. `harness.versions` (which runs `<cli> --version`) and `accounts.list` (stored state). When one is off or closed to the caller, the answer is "unknown" with the reason.

The owner, acting for themselves, names any folder. Everyone else, an agent or an MCP client included, reads inside the workspace only, and not at all when the repository is larger than that workspace.

Lists show 50 names at most, with the total and how many are left out.

## What Claude Code may upload

A plain `claude --cloud` can upload a copy of the repository, with the history of all branches ([Anthropic's page](https://code.claude.com/docs/en/claude-code-on-the-web)):

| Folder       | `upload`        | Why                                                                  |
| ------------ | --------------- | -------------------------------------------------------------------- |
| No remote    | `yes`           | Nothing to clone from                                                |
| `github.com` | `maybe`         | When the Claude GitHub App has no access, which is not readable here |
| Another host | `only-if-asked` | Needs `CCR_FORCE_BUNDLE=1`                                           |
| No commit    | `no`            | Nothing to work on                                                   |

`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` before the command stops the upload ([documented](https://code.claude.com/docs/en/env-vars)); every command shown here carries it.
