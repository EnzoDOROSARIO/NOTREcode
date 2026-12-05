import { stampIsland } from './stamp.ts'

/** "just now", "5m ago", "3h ago", "2d ago", "Dec 1" (TextKit.age): how long ago, read again every 30 seconds. */
export default stampIsland('relative')
