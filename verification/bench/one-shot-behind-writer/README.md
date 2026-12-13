# One-shot commands behind a starting server

How long `notre config get`, `doctor`, `threads list`, `plugins list`, `accounts list` and `status` take on a used home,
idle and behind a `notre serve` that is starting: its pid recorded live in `servers/served.json`, its port accepting and
never answering, and the home database write lock held (a boot migrating). node:sqlite waits on that lock
synchronously, 5 s per statement, so any write or transaction a one-shot boot opens stalls the whole command.

```sh
node apps/cli/build.ts --no-binaries --no-web
node verification/bench/one-shot-behind-writer/main.ts apps/cli/dist/notre.mjs 3
```

The proof that never times anything is `apps/cli/test/one-shot-behind-server.system.test.ts` (each command answers
while the lock is still held, no `database is locked`, no connection) and `apps/cli/test/boot-behind-writer.test.ts`
(a warm boot runs no write and opens no transaction).

## 2026-12-07, emi (WSL, 12 cores), median of 3, ms (exit code)

Before: main@origin e53b367aa265. After: this change on top of the one-shot write fixes (threads, thread-notify,
artifacts, memory, sessions, events-bus, members).

| command                      | before, idle | before, behind a starting server | after, idle | after, behind a starting server |
| ---------------------------- | ------------ | -------------------------------- | ----------- | ------------------------------- |
| notre config get server.port | 1252 (0)     | 6208 (0)                         | 1097 (0)    | 937 (0)                         |
| notre doctor                 | 2166 (0)     | 30013 (killed at 30 s)           | 2214 (0)    | 2168 (0)                        |
| notre threads list           | 976 (0)      | 30011 (killed at 30 s)           | 944 (0)     | 992 (0)                         |
| notre plugins list           | 1933 (0)     | 30015 (killed at 30 s)           | 1993 (0)    | 2028 (0)                        |
| notre accounts list          | 1604 (0)     | 21616 (5)                        | 1556 (0)    | 1507 (0)                        |
| notre status                 | 1950 (0)     | 21606 (5)                        | 1890 (0)    | 2023 (0)                        |

Connections to the starting server: 0 before and after. A command behind the server now costs what it costs idle.
