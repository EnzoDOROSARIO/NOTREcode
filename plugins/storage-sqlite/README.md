# @maocode/storage-sqlite

SQLite for every profile behind one interface, `SqlClient` from `effect/sql`. Plugins write SQL against `SqlClient`; the entry point picks the driver.

| Entry                                    | Layer                        | Runtime                                                                                                       |
| ---------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `@maocode/storage-sqlite/node`           | `node({ filename })`         | Node 24 (`node:sqlite` via `@effect/sql-sqlite-node`): WAL, 5 s busy timeout, foreign keys on                 |
| `@maocode/storage-sqlite/bun`            | `bun({ filename })`          | Bun (`bun:sqlite`). Separate entry: the Node client opens with extensions enabled, which Bun on macOS refuses |
| `@maocode/storage-sqlite/durable-object` | `durableObject(ctx.storage)` | Cloudflare Durable Objects; transactions go through the DO storage API                                        |

Each driver has its own entry so a Node bundle never imports `bun:sqlite` and a Worker bundle never imports Node code.

## Migrations

```ts
import { migrate } from '@maocode/storage-sqlite'

yield *
  migrate({
    plugin: 'threads',
    migrations: [{ id: '001-threads', run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.asVoid(sql`CREATE TABLE threads (...)`)) }],
  })
```

Each plugin owns its migrations, recorded by `(plugin, id)` in `_migrations`. Pending migrations run in order in one transaction, so a failure leaves nothing half applied. Concurrent calls apply each migration once. Call `migrate` from the plugin's `setup`.

`transaction(effect)` runs an effect in one transaction.

## Open

1. Down migrations are not supported; a plugin ships forward fixes.
2. The Durable Object layer is exercised by the deploy step, not by this package's tests.
