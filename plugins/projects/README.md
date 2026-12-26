# @notrecode/projects

One bounded read of a project's work for the Projects page: `projects.summary` answers one part for up to 50 projects
at once so a list paints each part as it arrives and one project never holds up the others.

## What it provides

| Operation          | Kind  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects.summary` | query | One part (`threads`, `reviews`, `pullRequests` or `history`) for each of up to 50 project paths, answered in the order given. `Threads` counts working, waiting and failed threads and lists up to three that need attention with their titles; `Reviews` counts the project's pending reviews, names the newest and says when the read filled its page (`capped`); `PullRequests` counts open pull requests and failing checks, carries the newest three and says when the read filled its page (`capped`); `History` gives the last revision and when the repository last fetched. An unavailable source answers `Unknown` with `off`, `denied`, `failed`, `noToken`, `notRepository` or `noRemote`, a message and the next step, never a zero. |

The operation is exposed to `@admin` alone (`notre projects summary` on the CLI, an MCP and agent tool, and a palette
action) because its rows name projects and reveal repositories. It invokes the sources as the caller: a source whose
plugin is off or whose read the caller's grant does not include stays `Unknown` instead of answering from the plugin's
own authority. Threads are read with bounded concurrency (4 at a time); a failed project is that project's `Unknown`
with the source's hint and the rest of the rows still answer.

The project list's pure order, `needsYouFirst(projects, parts)`, sorts waiting reviews first, then failed or waiting
threads, then failing pull requests, then working threads, and falls back to the rail's own placement (`byPlacement`).

## Settings

None yet: the plugin reads through the plugins that own the sources and keeps no state, so enabling or disabling it
changes nothing until a caller reads it.
