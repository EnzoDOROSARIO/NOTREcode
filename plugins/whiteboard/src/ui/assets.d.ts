/** A stylesheet imported with Vite's `?inline`: its text, drawn as a style element while the view that needs it is open. */
declare module '*.css?inline' {
  const css: string
  export default css
}
