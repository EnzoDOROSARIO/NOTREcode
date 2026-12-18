/**
 * The fleet lander's known reds (one-landing-path P16): failing unit test ids at main's tip, so a refusal says "already
 * red on main" or "new". Line 1 is `main <sha> <time>`, then `checked <file>` and `red <file> > <test>` rows. A row whose
 * file ran without that test failing is green now and goes (rows were once only carried forward, and the list reached
 * 107 while main was green); only a gate that lands or a rerun of main itself drops rows, never a refused gate.
 */

const redPrefix = 'red '

const redId = (line: string) => (line.startsWith(redPrefix) ? line.slice(redPrefix.length) : undefined)

const fileOf = (id: string) => id.split(' > ')[0] ?? id

export const LanderKnownReds = {
  redIds: (knownReds: string) => knownReds.split('\n').flatMap(line => redId(line) ?? []),
  fileOf,
  dropPassed: (input: { readonly knownReds: string; readonly ranFiles: ReadonlyArray<string>; readonly failingIds: ReadonlyArray<string> }) => {
    if (input.ranFiles.length === 0 || input.knownReds === '') return input.knownReds
    const ran = new Set(input.ranFiles)
    const failing = new Set(input.failingIds)
    const lines = input.knownReds.endsWith('\n') ? input.knownReds.slice(0, -1).split('\n') : input.knownReds.split('\n')
    const kept = lines.filter(line => {
      const id = redId(line)

      return id === undefined || !ran.has(fileOf(id)) || failing.has(id)
    })

    return [...new Set(kept)].map(line => `${line}\n`).join('')
  },
}
