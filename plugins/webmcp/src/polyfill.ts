/**
 * The MCP-B polyfill (`@mcp-b/global`, MIT, https://docs.mcp-b.ai): installs `document.modelContext` in a browser
 * without native WebMCP and serves the registered tools to the MCP-B extension and other MCP-B transports. Opt-in
 * per browser (`localStorage['notrecode.webmcp.polyfill'] = 'mcp-b'`): it is a separate lazy chunk, never in the page's
 * first load, and a page with native WebMCP never loads it.
 */
export const installPolyfill = async (): Promise<void> => {
  await import('@mcp-b/global')
}
