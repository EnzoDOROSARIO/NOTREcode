import { formatUserName } from './names.js'

export const receiptLine = user => `receipt: ${formatUserName(user)}`
