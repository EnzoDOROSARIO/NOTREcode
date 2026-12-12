import { formatUserName } from './names.js'

export const invoiceLine = user => `invoice: ${formatUserName(user)}`
