# windows(items, size)

- Returns the items cut into consecutive arrays of `size`, in order, starting at the first item.
- The last window holds the remainder when the length is not a multiple of `size`.
- `size` must be a positive integer; anything else (0, a negative, `1.5`, `NaN`) is refused with a `RangeError`.
- `items` is never mutated, and the returned arrays are new.
- An empty `items` gives `[]`.
- `src/index.js` re-exports `windows` beside `pieceOf`.
