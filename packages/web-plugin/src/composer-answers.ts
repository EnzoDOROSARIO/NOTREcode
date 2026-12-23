import { makePanelChannels } from './panel-channel.ts'

/**
 * One text input while a question waits (Slack's and iMessage's reply in place), one channel per thread tab: who the
 * composer answers (`as`, which it publishes, with whether its field holds text), the question whose Answering chip was closed, and the composer's last send
 * as the answer (`custom`, counted by `sent`), which the question card answers with its picks. Deciding and drawing it
 * are the composer's and the card's lazy chunks; the page's commands drive it too.
 */
interface ComposerAnswer {
  readonly as: string
  /** Who it would answer if its closed Answering chip were opened again; `''` while the chip is open or nothing waits. */
  readonly closed: string
  /** The field holds text while it answers: the card's choices step back, since a send answers with those words. */
  readonly typing: boolean
  readonly dismissed: string
  readonly custom: string
  readonly sent: number
}

export const composerAnswers = makePanelChannels<ComposerAnswer>({
  empty: { as: '', closed: '', typing: false, dismissed: '', custom: '', sent: 0 },
  same: (left, right) =>
    left.as === right.as && left.closed === right.closed && left.typing === right.typing && left.dismissed === right.dismissed && left.sent === right.sent,
})

/** Sends `custom` as the answer of the question `panel`'s composer answers; false when it answers none or `custom` is blank. */
export const sendAnswer = (options: { readonly panel: string; readonly custom: string }): boolean => {
  const channel = composerAnswers.of(options.panel)
  const now = channel.current()
  if (now.as === '' || options.custom.trim() === '') return false
  channel.publish({ ...now, custom: options.custom, sent: now.sent + 1 })
  return true
}
