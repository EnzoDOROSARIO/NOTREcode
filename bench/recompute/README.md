# Recompute benches

What maocode recomputes per call although its inputs did not change, ranked in
[the 2026-12-07 audit](../../docs/research/recompute-audit-2026-12-07.md). Each script prints one JSON line and never
asserts on time; the regression test beside each fix counts the work a second call does.

```sh
bash bench/recompute/session.sh [out-dir]              # traced scripted session on a scratch home, spans by name
node bench/recompute/trust-status.ts [project=.] [runs=20] [burst=12]
node bench/recompute/markdown-parse.ts [messages=80] [renders=50]
```

## Results

| Change                                         | Bench                                  | Machine                                  | Before                 | After              |
| ---------------------------------------------- | -------------------------------------- | ---------------------------------------- | ---------------------- | ------------------ |
| trust fingerprint shared by concurrent callers | `trust-status.ts . 20 12`, burst of 12 | Apple M4, macOS, Node 24, load 19-27, ×3 | 451-1 096 ms per burst | 40-59 ms per burst |
