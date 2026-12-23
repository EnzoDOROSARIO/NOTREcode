# What a browser test's session costs

```sh
pnpm exec vitest run --config verification/bench/web-session/vitest.config.ts
```

Run from the repository root, on a machine whose test browser is installed. Two measurements, each printing one JSON line;
no project includes them, so no gate runs them.

| File              | Line       | What it times (ms)                                                                                              |
| ----------------- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| `phases.test.ts`  | `[phases]` | `boot`: `openSession`; `browser`: the first page; `seed`: one scripted turn; `claim`: a read of the thread list |
| `sharing.test.ts` | `[shared]` | `boot`: `openSession`; `pages`: three pages on that one server, each from its open to a drawn thread list       |

The first numbers are in [plans/work/test-shape.md](../../../plans/work/test-shape.md) §5. That a session shared by several
cases stays clean is a claim, and tests hold it: `packages/web-testing/test/session-isolation.system.test.ts`,
`session-cache.test.ts` and `served-supervisor.system.test.ts`.
