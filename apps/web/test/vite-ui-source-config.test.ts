import { assert, describe, it } from '@effect/vitest'

const root = new URL('..', import.meta.url).pathname

interface VitePlugin {
  readonly name?: string | undefined
  readonly apply?: string | undefined
}

const pluginNamed = (config: { readonly plugins?: ReadonlyArray<unknown> | undefined }, name: string): VitePlugin | undefined => {
  const entries: ReadonlyArray<unknown> = (config.plugins ?? []).flatMap(entry => (Array.isArray(entry) ? entry : [entry]))
  const found = entries.find(plugin => typeof plugin === 'object' && plugin !== null && 'name' in plugin && plugin.name === name)
  // SAFETY: a Vite plugin object is the only entry with a `name` in the config's plugin list.
  return found as VitePlugin | undefined
}

describe('the dev source map plugin is dev only', () => {
  it('runs in the dev server only, so a production build carries no source path', async () => {
    const { webViteConfig } = await import('../src/vite-config.ts')
    const plugin = pluginNamed(webViteConfig({ root }), 'notrecode:ui-sources')
    assert.isDefined(plugin)
    assert.strictEqual(plugin?.apply, 'serve')
    assert.isUndefined(pluginNamed(webViteConfig({ root, env: { NOTRECODE_UI_SOURCES: '0' } }), 'notrecode:ui-sources'), 'NOTRECODE_UI_SOURCES=0 turns it off')
  })
})
