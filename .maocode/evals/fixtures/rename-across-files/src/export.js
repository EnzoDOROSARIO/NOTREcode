import { formatUserName } from './names.js'

export const exportLine = user => `export: ${formatUserName(user)}`
