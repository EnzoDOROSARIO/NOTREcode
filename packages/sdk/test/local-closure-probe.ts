// oxlint-disable-next-line no-restricted-imports -- a module load hook is Node's own loader API: no Effect service observes which modules a process loads
import { registerHooks } from 'node:module'

/**
 * Run by `local-closure.test.ts` under plain `node`, once per home: opens the in-process client on that home, reads one
 * list through it, and prints on one `local-closure\t` line every source file of this checkout Node evaluated, with the
 * file that first imported each. The hook is registered before anything else is imported, so the list is the client's
 * whole boot. Whether the agent loop is on is the home's own config.
 *
 * `node local-closure-probe.ts <home>`
 */

const loaded: Array<string> = []
const importer = new Map<string, string>()
registerHooks({
  resolve: (specifier, context, nextResolve) => {
    const resolved = nextResolve(specifier, context)
    if (!importer.has(resolved.url)) importer.set(resolved.url, context.parentURL ?? '')
    return resolved
  },
  load: (url, context, nextLoad) => {
    loaded.push(url)
    return nextLoad(url, context)
  },
})

const home = process.argv[2] ?? ''
const { connectLocal } = await import('../src/index.ts')

const client = connectLocal({ home, project: null })
await client.threads.list({})
await client.close()

// Sources only: the checkout's own files, never a dependency under the store.
const sources = loaded.filter(url => url.startsWith('file:') && !url.includes('/node_modules/'))
console.log(`local-closure\t${JSON.stringify(sources.map(url => ({ url, from: importer.get(url) ?? '' })))}`)
