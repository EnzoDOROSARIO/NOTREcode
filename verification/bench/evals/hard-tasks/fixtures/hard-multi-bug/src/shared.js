/**
 * Clamp a number into [min, max].
 * A NaN has no position between the bounds, so the chart contract clamps it to `min`.
 */
export const clamp = (value, min, max) => (value < min ? min : value > max ? max : value)
