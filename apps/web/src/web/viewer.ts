import { Option } from 'effect'

const loopbackHostnames: ReadonlyArray<string> = ['127.0.0.1', 'localhost', '[::1]', '::1']

export const remoteView = (options: { readonly served: boolean; readonly hostname: string }) =>
  options.served && !loopbackHostnames.includes(options.hostname) && !options.hostname.endsWith('.localhost')

/**
 * Who this page speaks for, once the transport answered: the served page's session participant, or the participant the
 * dev/paired transport authenticated. Views that name another person (the thread list's creator label) compare against
 * it; `entry.ts` fills it once the connection exists, and it stays empty until then.
 */
export const viewer = {
  participant: Option.none<string>(),
  /**
   * This page came from `mao serve` (`<meta name="maocode-served">`), so it is a client of another machine's
   * installation: the first-run checklist is that installation's own shell work, not the browser's.
   */
  served: false,
  /**
   * This page reached the installation from another machine: served, and its origin is not this machine's loopback
   * (`remoteView`). The first-run card is the host's own shell work, so the empty page names
   * `mao setup` on the host instead of drawing it.
   */
  remote: false,
}
