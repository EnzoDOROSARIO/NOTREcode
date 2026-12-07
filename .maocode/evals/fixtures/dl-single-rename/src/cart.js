import { withTax } from './tax.js'

export const cartTotal = items => withTax(items.reduce((sum, item) => sum + item.price, 0))
