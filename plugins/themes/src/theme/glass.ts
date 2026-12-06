/** Where the glass reaches full strength across the width: it ramps in from each edge (dshfiles `GLASS_PLATEAU`). */
const plateau = [22, 78] as const

/**
 * The glass between a picture and the conversation, ported from dshfiles plugin-ui `glassDeclarations` (MIT): the
 * picture's tint at its opacity, strongest under the conversation column and fading out toward the sides, so the picture
 * stays crisp at the edges. A gradient, not a mask or a filter: nothing per frame.
 */
export const glassLayer = (tint: string, opacity: number): HTMLDivElement => {
  const element = document.createElement('div')
  const strength = `color-mix(in srgb, ${tint} ${Math.round(opacity * 100)}%, transparent)`
  Object.assign(element.style, {
    position: 'absolute',
    inset: '0',
    backgroundImage: `linear-gradient(90deg, transparent 0%, ${strength} ${plateau[0]}%, ${strength} ${plateau[1]}%, transparent 100%)`,
  })
  return element
}
