/**
 * When a moving decoration may draw, as dshfiles' `SceneView.moving` decides it: the tab shown and focused, and no
 * reduced-motion request. The page asked for motion already (the Motion switch); this follows what changes while the
 * decoration is up, so a hidden or unfocused tab paints nothing and a reduced-motion request freezes the picture.
 */

/** Frames per second a backdrop draws at most: a background, not a game (dshfiles caps its pond at 30 too). */
export const backdropFrameRate = 30

export const watchMotion = (onChange: (moving: boolean) => void): (() => void) => {
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
  let last: boolean | undefined
  const check = () => {
    const moving = !document.hidden && document.hasFocus() && reduced?.matches !== true
    if (moving === last) return
    last = moving
    onChange(moving)
  }
  document.addEventListener('visibilitychange', check)
  globalThis.addEventListener('focus', check)
  globalThis.addEventListener('blur', check)
  reduced?.addEventListener('change', check)
  check()
  return () => {
    document.removeEventListener('visibilitychange', check)
    globalThis.removeEventListener('focus', check)
    globalThis.removeEventListener('blur', check)
    reduced?.removeEventListener('change', check)
  }
}
