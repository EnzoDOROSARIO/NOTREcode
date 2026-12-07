#!/bin/sh
# Reference solution: the shared clamp contract plus the two independent bugs.
cat > src/shared.js <<'JS'
/**
 * Clamp a number into [min, max].
 * A NaN has no position between the bounds, so the chart contract clamps it to `min`.
 */
export const clamp = (value, min, max) => (Number.isNaN(value) ? min : value < min ? min : value > max ? max : value)
JS
cat > src/c.js <<'JS'
/** The mean of a list; an empty list has none, so it is 0. */
export const mean = values => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length)
JS
cat > src/d.js <<'JS'
/** The `count` largest numbers, largest first. */
export const topN = (items, count) => [...items].sort((left, right) => right - left).slice(0, count)
JS
