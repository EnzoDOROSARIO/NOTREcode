import { formatUserName } from './names.js'

export const reportLine = user => `report: ${formatUserName(user)}`
