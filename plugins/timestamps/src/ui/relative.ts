import { stampIsland } from './stamp.ts'

/** "now", "5m ago", "3h ago", "Yesterday", "Dec 1": how long ago, read again every 30 seconds. */
export default stampIsland('relative')
