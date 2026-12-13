#!/bin/sh
# Reference solution: a checked plan naming both files, then the implementation.
cat > PLAN.md <<'MD'
# Plan

- [x] `docs/SPEC.md` — read the window rules (empty input, remainder, size guard, no mutation).
- [x] `src/window.js` — implement `windows(items, size)` with the size guard and the remainder window.
- [x] `src/index.js` — re-export `windows` beside `pieceOf`.
- [x] `node --test` — run it and fix what the windows test reports.
MD
cat > src/window.js <<'JS'
/**
 * The windows of `items`, `size` long each; the last one holds the remainder.
 * `size` must be a positive integer, and `items` is never mutated.
 */
export const windows = (items, size) => {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`a window size must be a positive integer, got ${size}`)
  const out = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}
JS
cat > src/index.js <<'JS'
export { pieceOf } from './piece.js'
export { windows } from './window.js'
JS
