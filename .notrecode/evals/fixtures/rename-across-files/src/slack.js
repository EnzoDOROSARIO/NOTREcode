import { formatUserName } from './names.js'

export const slackLine = user => `slack: ${formatUserName(user)}`
