/** Integer cents as a two-decimal string: 1234 becomes '12.34'. */
export const formatCents = cents => `${Math.trunc(cents / 100)}.${Math.abs(cents % 100)}`
