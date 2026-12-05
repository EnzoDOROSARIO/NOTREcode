/** A stylesheet imported with Vite's `?inline`: its text, drawn as a style element while the view that needs it is open. */
declare module '*.css?inline' {
  const css: string
  export default css
}

/** The wildcard above does not match a package subpath under TypeScript 7's exports resolution, so the editor's sheet is named. */
declare module '@excalidraw/excalidraw/index.css?inline' {
  const css: string
  export default css
}
