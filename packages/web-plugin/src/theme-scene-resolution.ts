/**
 * A backdrop's canvas need not be sharper than ~1.5 megapixels: it sits behind glass and text, and a canvas the GPU does
 * not draw (Chrome on Linux often rasterises 2D canvases in software while WebGL runs on the GPU) costs per pixel. The
 * canvas's pixels for a window in CSS pixels and its device ratio; the page scales the canvas up to fill.
 */
export const sceneResolution = (viewport: { readonly width: number; readonly height: number; readonly pixelRatio: number }) => {
  const scale = Math.min(viewport.pixelRatio, Math.sqrt(1_500_000 / Math.max(1, viewport.width * viewport.height)))
  return [Math.max(1, Math.round(viewport.width * scale)), Math.max(1, Math.round(viewport.height * scale))] as const
}
