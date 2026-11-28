# @maocode/storage-sqlite

The SQLite driver for [`@maocode/storage`](../../packages/storage/README.md): it opens one `SqlClient` per profile, with WAL, a 5 s
busy timeout, foreign keys on and the `storage.sqlite.synchronous` mode. Plugins write SQL against `SqlClient` from
`effect/sql` and call `migrate`/`transaction` from the contract package; this package decides how that client is opened.

| Entry                                    | What                                                             | Runtime                                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `@maocode/storage-sqlite`                | `sqliteDriver`, the default driver (`storage.driver` unset)      | Node, Bun: whichever platform opened it                                                                                       |
| `@maocode/storage-sqlite/node`           | `node({ filename })`                                             | Node 24 (`node:sqlite` via `@effect/sql-sqlite-node`): WAL, 5 s busy timeout, foreign keys on                                 |
| `@maocode/storage-sqlite/bun`            | `bun({ filename })`                                              | Bun (`bun:sqlite`). Separate entry: the Node client opens with extensions enabled, which Bun on macOS refuses                 |
| `@maocode/storage-sqlite/durable-object` | `durableObject(ctx.storage)`                                     | Cloudflare Durable Objects; transactions go through the DO storage API, so it is built directly, not offered as a file driver |
| `@maocode/storage-sqlite/platform`       | `platformSqlite({ filename })`, the layer `sqliteDriver` returns | The boot-failure paths (`apps/cli/src/lkg`) open the file through it without loading `@maocode/runtime`                       |

Each driver has its own entry so a Node bundle never imports `bun:sqlite` and a Worker bundle never imports Node code.

## Tests

`test/storage.test.ts` proves the driver's own behaviour (WAL, `synchronous`, migrations, rollback, foreign keys).
The driver-agnostic cases any provider must pass live with the contract, in `@maocode/storage/testing`.

## Open

1. Down migrations are not supported; a plugin ships forward fixes.
2. The Durable Object layer is exercised by the deploy step, not by this package's tests.
