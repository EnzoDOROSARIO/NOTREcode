import { formatUserName } from './names.js'

export const auditLine = user => `audit: ${formatUserName(user)}`
