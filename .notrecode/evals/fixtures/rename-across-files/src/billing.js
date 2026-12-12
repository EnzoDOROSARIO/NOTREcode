import { formatUserName } from './names.js'

export const billingLine = user => `billing: ${formatUserName(user)}`
