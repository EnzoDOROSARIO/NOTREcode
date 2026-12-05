/**
 * How a row's time reads, from the time it carries and the time it is drawn at. The full date is the tooltip; the row
 * says only what tells two rows apart at a glance, as DSH does.
 */
export class Stamp {
  /** "21:40" today, "Yesterday 21:40", "Dec 1, 21:40" this year, "Dec 1, 2025, 21:40" before. */
  static readonly absolute = (at: number, now: number): string => {
    const date = new Date(at)
    const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    const today = new Date(now)
    if (date.toDateString() === today.toDateString()) return time
    if (date.toDateString() === new Date(now - 86_400_000).toDateString()) return `Yesterday ${time}`
    const day = date.toLocaleDateString(
      undefined,
      date.getFullYear() === today.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' },
    )
    return `${day}, ${time}`
  }

  /** The tooltip: the whole date and the time to the second. */
  static readonly full = (at: number): string => new Date(at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' })
}
