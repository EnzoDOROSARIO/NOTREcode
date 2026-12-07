# Recompute benches

What maocode recomputes per call although its inputs did not change, ranked in
[the 2026-12-07 audit](../../docs/research/recompute-audit-2026-12-07.md). Each script prints one JSON line and never
asserts on time; the regression test beside each fix counts the work a second call does.

```sh
bash bench/recompute/session.sh [out-dir]              # traced scripted session on a scratch home, spans by name
node bench/recompute/trust-status.ts [project=.] [runs=20] [burst=12]
node bench/recompute/markdown-parse.ts [messages=80] [renders=50]
node bench/recompute/workspace-changes.ts [asks=20]
node bench/recompute/editors-detect.ts [runs=20]
```

## Results

| Change                                                  | Bench                                            | Machine                                  | Before                                           | After                        |
| ------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------ | ---------------------------- |
| trust fingerprint shared by concurrent callers          | `trust-status.ts . 20 12`, burst of 12           | Apple M4, macOS, Node 24, load 19-27, ×3 | 451-1 096 ms per burst                           | 40-59 ms per burst           |
| unchanged files' hashes reused by stamp                 | `trust-status.ts . 20 12`, sequential            | Apple M4, macOS, Node 24, load 16-19, ×3 | 44-64 ms per call                                | 21-34 ms per call            |
| Changes card read once per operation head               | `workspace-changes.ts 20`, unchanged workspace   | Apple M4, macOS, Node 24, load 18-24, ×3 | 297-510 ms, 5 processes per ask                  | 68-110 ms, 1 process per ask |
| editors re-detected only when a searched folder changes | `editors-detect.ts 20`, this Mac's PATH and apps | Apple M4, macOS, Node 24, load 25-28, ×3 | 21-67 ms per detection (1.66 s cold, live trace) | 1.0-2.5 ms per key check     |

After the memo a call still walks `.maocode/` and stats each file twice (the walk's `lstat` and the change stamp); the
hashing is gone.
