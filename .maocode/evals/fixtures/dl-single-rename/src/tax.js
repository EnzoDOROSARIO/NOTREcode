const RATE = 0.2

export const calc = amount => Math.round(amount * RATE * 100) / 100

export const withTax = amount => amount + calc(amount)
