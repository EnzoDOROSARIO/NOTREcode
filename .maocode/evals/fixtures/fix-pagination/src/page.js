export const page = (items, number, size) => items.slice(number * size, number * size + size - 1)

export const pageCount = (items, size) => Math.floor(items.length / size)
