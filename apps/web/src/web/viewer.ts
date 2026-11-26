import { Option } from 'effect'

/**
 * Who this page speaks for, once the transport answered: the served page's session participant, or the participant the
 * dev/paired transport authenticated. Views that name another person (the thread list's creator label) compare against
 * it; `entry.ts` fills it once the connection exists, and it stays empty until then.
 */
export const viewer = { participant: Option.none<string>() }
