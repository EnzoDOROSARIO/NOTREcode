# Native cores

Small native versions of our hottest pure functions, written to learn why they are faster and then to fix the TypeScript. Nothing here ships.

The subjects are the YumCSS source scan, the largest part of a web build that is ours to change, and the sizing of traced answers, which runs on every operation.

| Core        | What it answers                                                          |
| ----------- | ------------------------------------------------------------------------ |
| `gate`      | can this file import a CSS source, from its text alone                   |
| `positions` | line and column of every `css` in a file                                 |
| `json-size` | bytes a text takes as a JSON string (`plugins/tracing/src/json-size.ts`) |

All versions read one corpus from stdin (`<byte length>\n<bytes>`, repeated) and print `<core> <count> <hash> <best ns>`. `bench.mjs` fails when a native count or hash differs from the TypeScript one.

## Run

Builds run on Linux, in a sandbox without network, home or secrets, as for every downloaded build tool.

```sh
node bench.mjs corpus ../.. corpus.bin
rustc -O -C target-cpu=x86-64-v3 -C panic=abort rust/gate.rs -o gate-rust
(cd blood && blood build gate.main -o ../gate-blood)
node bench.mjs run <yumcss package> corpus.bin 20 ./gate-rust ./gate-blood
```

## Results

2026-12-23, AMD Ryzen 5 2600, Node 24.11.1, Rust 1.90.0, Blood 0.0.19. Corpus: 2,496 files, 25.3 MB. Best of 15 rounds, in milliseconds; every version gave the same answers. The native binaries ran in the sandbox.

| Core        | TypeScript before   | TypeScript now | Blood | Rust | Rust with overflow checks |
| ----------- | ------------------- | -------------- | ----- | ---- | ------------------------- |
| `gate`      | 7.6 (looser answer) | 31             | 4.9   | 67   | 80                        |
| `positions` | 53                  | 12             | 2.4   | 19   | 18                        |
| `json-size` | 105                 | 64             | 43    | 9.0  | 65                        |

The parse the gate avoids, on the same corpus: 1,132 files and 2,409 ms with the old gate, 256 files and 781 ms with the new one.

The parser's hand-over, on those 256 files: 1,320 ms through JSON, 203 ms through raw transfer, every tree equal.

Our web build, old and new YumCSS in alternation on a busy host (load 24 to 29), two builds each, same output:

| YumCSS | Transform         | CPU of the build |
| ------ | ----------------- | ---------------- |
| 0.2.5  | 11.6 s and 11.8 s | 27 s and 27 s    |
| branch | 8.0 s and 7.7 s   | 23 s and 24 s    |

With the gate and the line table alone the build did not get measurably faster.

## What the measurements say

1. **The cost was the hand-over, not the parse.** `oxc-parser` is native, but it wrote its tree as JSON (158 MB in one web build) and JavaScript read it back. Raw transfer reads the parser's memory instead. This is the one change that moved our build.
2. **A bench on a corpus is not the build.** The new gate skips three files in four here, yet our build already limits the scan to the view folders: it went from 468 parses to 375, and from 158 MB of JSON to 141 MB. The gate helps an application that scans everything.
3. **The search matters more than the language.** Blood wins `gate` because its standard library has a fast byte search. Plain Rust, with a loop or with `str::find`, is slower than V8's `includes`.
4. **No branch per byte lets the compiler take many bytes at once.** Rust does `json-size` in 9 ms, and in 65 ms with overflow checks, which stop that. Those checks are always on in Blood. In TypeScript a table instead of up to nine comparisons gives about a third less time.
5. **Work once per file, not once per match.** Finding the line starts once made `positions` four times faster.

No core is worth shipping as a native binary: the TypeScript ones now cost milliseconds per build. What is left in YumCSS is about ten walks over the same tree, each cheap; grouping the nodes by type once would let most walks skip almost every node.

## Languages

- **Blood** first: slices and a fast byte search in its standard library, C-like code, bounds and overflow checks kept in release. Compare it with Rust built with `-C overflow-checks=yes` too.
- **Rust** second: the known reference.
- **Ultra** has no version here. It builds static binaries without a C compiler, but its strength is checked state machines, and it needs its own seed binary to start. Try it on a state machine, not on a text scan.

## Limits

The corpus is every script under `apps/*/src`, `packages/*/src` and `plugins/*/src`, more than one web build transforms. The TypeScript cores read one character per byte, so their strings are the compact kind; a file with other characters is slower in a real build.

## Test selection imports

Run `node poc/native-cores/outline.ts` from the repository root. It reads the scripts once, then times Oxc and a simple TypeScript scan in both orders. The scan handles common named imports and falls back to Oxc. Outside the timed section, the script compares serialized bindings, sources in insertion order and the computed-import flag. It prints milliseconds and fails with the paths that differ.

On 2026-12-26 the original experiment on m1 (fleet run `14b1d324b6a3213c`) matched all 9,833 scripts. Oxc took 1,750 and 2,590 ms. The shortcut took 1,255 and 1,244 ms. Keep Oxc for selection. A line inside a comment or template can look like an import, so a future mismatch can be a limitation of the experiment.
