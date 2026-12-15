import { clamp } from './shared.js'

/** A value rounded to its ten and held inside 0 to 90. */
export const bucket = value => clamp(Math.round(value / 10) * 10, 0, 90)
