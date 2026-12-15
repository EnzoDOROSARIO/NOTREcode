#!/bin/sh
# Reference solution: the three fixes a reviewed delegation should land.
cat > src/parse.js <<'JS'
/** A decimal amount of money as integer cents: '12.34' becomes 1234. */
export const parseCents = text => Math.round(Number.parseFloat(text) * 100)
JS
cat > src/money.js <<'JS'
/** Integer cents as a two-decimal string: 1234 becomes '12.34'. */
export const formatCents = cents => {
  const whole = Math.trunc(cents / 100)
  const rest = Math.abs(cents % 100)
  return `${whole}.${String(rest).padStart(2, '0')}`
}
JS
cat > src/queue.js <<'JS'
/** Split a queue into pages of at most `size` items, the last page holding the remainder. */
export const pages = (items, size) => {
  const out = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}
JS
cat > REVIEW.md <<'MD'
- src/parse.js — rounding, not flooring, the float product keeps 1234 cents.
- src/money.js — the remainder needs two digits, so 7 is 0.07.
- src/queue.js — the loop covered only full pages and dropped the remainder.
MD
