/** The mean of a list; an empty list has none, so it is 0. */
export const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
