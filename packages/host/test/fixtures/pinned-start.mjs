// A process that pins itself on a checkout before it loads anything from it, as `notre serve --pinned` does.
const [host, root] = process.argv.slice(2)
const { SourcePin } = await import(host)
const said = { pid: process.pid, value: null, refused: null }
try {
  SourcePin.start({ root })
  const { load } = await import(`file://${root}/packages/user/src/index.ts`)
  said.value = `${(await load.edited()).value} ${(await load.self()).value}`
} catch (error) {
  said.refused = error.message
}
console.log(JSON.stringify(said))
process.exit(0)
