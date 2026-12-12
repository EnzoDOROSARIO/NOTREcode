const roundCents = value => Math.round(value * 100) / 100

/** The total of a cart: the items' sum, less a percentage discount, plus tax, rounded to cents. */
export const total = (items, { discountPercent = 0, taxRate = 0 } = {}) => {
  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0)
  const discounted = subtotal - discountPercent
  return roundCents(discounted * (1 + taxRate))
}
