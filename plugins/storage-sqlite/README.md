# @notrecode/storage-sqlite

The SQLite driver for [`@notrecode/storage`](../../packages/storage/README.md): it opens one `SqlClient` per profile, with WAL, a 5 s
busy timeout, foreign keys on and the `storage.sqlite.synchronous` mode. Plugins write SQL against `SqlClient` from
`effect/sql` and call `migrate`/`transaction` from the contract package; this package decides how that client is opened.

| Entry                                      | What                                                        | Runtime                                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `@notrecode/storage-sqlite`                | `sqliteDriver`, the default driver (`storage.driver` unset) | Node, Bun: whichever platform opened it                                                                                       |
| `@notrecode/storage-sqlite/durable-object` | `durableObject(ctx.storage)`                                | Cloudflare Durable Objects; transactions go through the DO storage API, so it is built directly, not offered as a file driver |

The root also exports the layers behind `sqliteDriver`, as `SqlitePlatform`: `.node({ filename })` opens through Node 24's
`node:sqlite` (`@effect/sql-sqlite-node`), `.bun({ filename })` through Bun's `bun:sqlite` — a separate client, because the
Node one opens with extensions enabled and Bun on macOS refuses that — and `.open({ filename })` picks between them, which
is what `sqliteDriver` returns; the boot-failure paths in `apps/cli/src/lkg` open the file through it without loading
`@notrecode/runtime`. They live in `@notrecode/storage`'s `platform-sqlite` module and are re-exported here, because the
last-known-good fallback opens a database before any plugin layer loads, so the selection cannot live in a plugin.

## Tests

`test/storage.test.ts` proves the driver's own behaviour (WAL, `synchronous`, migrations, rollback, foreign keys).
The driver-agnostic cases any provider must pass live with the contract, in `@notrecode/storage/testing`.

## Open

1. Down migrations are not supported; a plugin ships forward fixes.
2. The Durable Object layer is exercised by the deploy step, not by this package's tests.
