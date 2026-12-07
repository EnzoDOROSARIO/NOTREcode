import { clamp } from './shared.js'

/** A score as a 0 to 100 bar width. */
export const barWidth = score => clamp(score, 0, 100)
