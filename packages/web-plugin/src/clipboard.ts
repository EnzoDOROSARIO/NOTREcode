import { Effect, Schema } from 'effect'

/**
 * Putting text the page shows onto the clipboard. `navigator.clipboard` exists only in a secure context (https,
 * localhost or a tailnet HTTPS origin): a phone opening the app over plain HTTP on a LAN address gets the textarea
 * fallback instead, so a copy button still works there.
 */

/** Copying is unavailable and the line has to be selected by hand. */
export class CopyUnavailable extends Schema.TaggedError<CopyUnavailable>()('CopyUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The pre-clipboard path, which is all a page served over plain HTTP from a phone or LAN address has. */
const legacyCopy = (text: string): boolean => {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  return copied
}

/** The exact text a view shows, onto the clipboard; `false` when neither path works. */
export const copyText = (text: string): Effect.Effect<boolean> =>
  Effect.suspend((): Effect.Effect<boolean> => {
    // SAFETY: `navigator.clipboard` is missing outside a secure context, which the `undefined` branch below handles.
    // oxlint-disable-next-line maocode/no-secure-context-api -- guarded: a page without a secure context takes the textarea fallback below
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined) return Effect.sync(() => legacyCopy(text))
    return Effect.tryPromise({
      try: () => clipboard.writeText(text).then(() => true),
      catch: cause =>
        new CopyUnavailable({
          message: cause instanceof Error ? cause.message : 'the clipboard write failed',
          hint: 'Select the line and copy it by hand.',
        }),
    }).pipe(Effect.catch(() => Effect.succeed(legacyCopy(text))))
  })
