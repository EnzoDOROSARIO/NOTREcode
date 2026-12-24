# How do good apps stay usable when their server or machine is busy? (2026-12-24)

For [plans/work/responsive.md](../plans/work/responsive.md), owner ask `xmatct9e`. Read in the source unless marked otherwise.

| Source                                                                  | What it does                                                                     | Verdict                                                     |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| t3code `apps/web/src/connection/storage.ts` (`6c0626ae6`)               | Keeps answers in IndexedDB with limits: 256 rows, 32 MB, 4 MB each, 30 days      | Adapt, after the other pages: with a list of allowed fields |
| opencode `packages/app/src/home/sessions/load-machine.ts` (`8fbc3def1`) | Draws the cached list, queues one refresh, shows a placeholder only after 250 ms | Adopt the held list and the one queued refresh              |
| VS Code `rpcProtocol.ts`                                                | Acknowledges each call and names the other side unresponsive after 3 s           | Adapt in the watchdog                                       |
| Zed `sqlez/thread_safe_connection.rs`                                   | One background thread writes, each reading thread has its own connection         | Adopt the shape for the database (`^dbrdc5w1`)              |
| Linear (write-ups by others, not its source)                            | The page works on a local copy and syncs behind it                               | Reject for now: much larger than the problem                |
| Codex (searched only, not read through)                                 | Nothing found that applies                                                       | Unknown                                                     |

## Council

Three rounds, two seats (Claude Opus 5.5, GPT Astra). A third and fourth seat (Flash, Gemini) could not answer: allowance spent, account refused.
The first order scored 6/10 from both. They moved the check before the fixes and the database ahead of the polish. The corrected order scored 8/10 from both.
