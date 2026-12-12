import { truncate } from './strings.js'

export const cardOf = (title, body) => ({ title, body: truncate(body, 40) })
