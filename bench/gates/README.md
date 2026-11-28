# Gate wall times

Every gate that has to be green before a change lands, measured one at a time on this Mac (M1, Node 24, warm page
cache), three runs each, with `measure.sh`. Two trees: a clean checkout, and the same checkout after a comment is added
to one file of one plugin (`plugins/watchtower/src/catalog.ts`).

```sh
node --run lint                      # lint-ratchet, then workspace cycles, then knip
node --run regen -- --check          # every generator's own check
node verification/src/scratch/main.ts map --check   # the feature map against the operation registry
node --run features:check            # every plugin's features.json against the files it names
```

`typecheck` is timed through `node tooling/typecheck/main.ts`, which is what `node --run typecheck` runs.

## Before

Milliseconds, three runs, median of the three.

| Gate                           | clean tree                 | after one plugin file changed |
| ------------------------------ | -------------------------- | ---------------------------- |
| `typecheck` (`tsrs --fast`)     | 1517, 1418, 1429 → **1429** | 1629, 1620, 1785 → **1629** |
| `lint` (ratchet, cycles, knip)  | 9710, 5598, 5636 → **5636** | 6182, 5704, 5357 → **5704** |
| `regen -- --check`              | 7440, 7084, 6924 → **7084** | 7075, 6780, 7173 → **7075** |
| `map --check`                   | 3448, 3956, 3355 → **3448** | 3531, 3449, 3290 → **3449** |
| `features:check`                | 361, 370, 368 → **368**     | 329, 352, 371 → **352**     |

The first `lint` run pays a cold page cache; the other two are the number to compare against.

## Where the time goes

1. `regen --check` (7.1 s) spawns five child processes, and the three that boot a kernel to read the operation registry
   (`packages/sdk`, `docs/reference`, `cli-exposed`) are most of it. Every run redoes that work whether or not anything
   the generator reads changed.
2. `map --check` (3.4 s) is almost entirely `Registry.operations()`: three `mao` CLI processes on a fresh home, again
   regardless of what changed.
3. `typecheck` (1.4 s) is one `tsrs` process over the whole repository. `tsrs --help` offers no project scope: it takes
   `-p <project>` or files, and `-p` cannot be mixed with files (`error TS5042`), so "only the changed workspace packages
   plus their dependents" would mean generating a narrowed tsconfig.
4. `lint` (5.6 s) is three tools over the whole tree, two of which (cycles, knip) already keep their own caches
   (`node_modules/.cache/knip`, jiti's transform cache).
5. `features:check` (0.37 s) spawns nothing: it decodes ~200 `features.json` files and stats the files they name.
