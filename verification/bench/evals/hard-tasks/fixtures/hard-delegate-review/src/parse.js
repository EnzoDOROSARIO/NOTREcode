/** A decimal amount of money as integer cents: '12.34' becomes 1234. */
export const parseCents = text => Math.floor(Number.parseFloat(text) * 100)
