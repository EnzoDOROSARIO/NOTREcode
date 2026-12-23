// A process that runs from a checkout: pinned (or not) at its start, it loads the rest once a byte arrives on stdin.
const [host, root, mode] = process.argv.slice(2)
const { pinModules, readSourceRevision } = await import(host)
const revision = readSourceRevision({ root })
if (mode === 'pinned') pinModules(revision)
const { load } = await import(`file://${root}/packages/user/src/index.ts`)
console.log('ready')
await new Promise(resolve => process.stdin.once('data', resolve))
const answers = {}
for (const name of Object.keys(load)) {
  try {
    answers[name] = (await load[name]()).value
  } catch (error) {
    answers[name] = `failed: ${error.code ?? error.name}`
  }
}
console.log(JSON.stringify({ answers, replaced: [...revision.replaced].sort() }))
process.exit(0)
