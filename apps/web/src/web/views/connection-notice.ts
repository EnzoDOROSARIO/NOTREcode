import type { Html } from '@effect/ui/html'
import { css } from '../design/css.ts'

/**
 * One line under the panel header while the page is not connected (plan: WW6). The rail's dot is a colour nobody reads
 * from across a room, and it says nothing about what a drop costs; this strip says it in words, once, and stays away
 * while the connection is up.
 *
 * Copy rules: name the way back (it reconnects on its own, or the person reloads), then what stays (the thread, the
 * draft). It never offers to send or retry: a write that never left is the transport's to resume, and a person's draft
 * is theirs until they press Send.
 */

const styles = {
  strip: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    color: 'fg',
    fontSize: 'xs',
  }),
  reconnecting: css.class({ backgroundColor: 'warning-subtle' }),
  closed: css.class({ backgroundColor: 'danger-subtle' }),
  heading: css.class({ fontWeight: 'semibold' }),
  detail: css.class({ color: 'fg-muted' }),
}

interface Notice {
  /** `warning-subtle` while the page finds its way back, `danger-subtle` once it gave up. */
  readonly tone: string
  readonly heading: string
  readonly detail: string
}

const notices = new Map<string, Notice>(
  Object.entries({
    connecting: {
      tone: styles.reconnecting,
      heading: 'Connecting to the server…',
      detail: 'This thread and anything you typed stay on the page, and send once it is back.',
    },
    reconnecting: {
      tone: styles.reconnecting,
      heading: 'Reconnecting to the server…',
      detail: 'Reconnecting happens on its own. This thread and anything you typed stay on the page, and send once it is back.',
    },
    closed: {
      tone: styles.closed,
      heading: 'Disconnected from the server.',
      detail: 'This thread and anything you typed stay on the page. Reload the page to reconnect.',
    },
  }),
)

/** The strip for a status, or nothing while the page is connected. */
export const connectionNotice = <M>(h: Html.H<M>, status: string) => {
  const notice = notices.get(status)
  if (status === 'connected' || notice === undefined) return null
  return h.div
    .attr('id', 'connection-notice')
    .attr('data-status', status)
    .attr('role', 'status')
    .class(styles.strip)
    .class(notice.tone)
    .children(h.span.class(styles.heading).children(notice.heading), h.span.class(styles.detail).children(notice.detail))
}
