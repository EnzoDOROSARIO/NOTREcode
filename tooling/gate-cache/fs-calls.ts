/**
 * The `node:fs` calls a read recorder wraps, and what each says about the path it names first: its content was read, its
 * folder was listed, or it was only asked for (exists, stat, access — also of a path that is not there yet). Shared by
 * the recorder of a gate's reads (`record-reads.ts`) and the one of a test file's (`tooling/vitest/trace-reads.ts`).
 */
export type ReadKind = 'read' | 'listed' | 'probed'

export const fsCalls = [
  ['readFileSync', 'read'],
  ['readFile', 'read'],
  ['createReadStream', 'read'],
  ['openSync', 'read'],
  ['open', 'read'],
  ['readdirSync', 'listed'],
  ['readdir', 'listed'],
  ['opendirSync', 'listed'],
  ['opendir', 'listed'],
  ['existsSync', 'probed'],
  ['statSync', 'probed'],
  ['stat', 'probed'],
  ['lstatSync', 'probed'],
  ['lstat', 'probed'],
  ['accessSync', 'probed'],
  ['access', 'probed'],
  ['realpathSync', 'probed'],
  ['realpath', 'probed'],
] as const

export const fsPromiseCalls = [
  ['readFile', 'read'],
  ['open', 'read'],
  ['readdir', 'listed'],
  ['opendir', 'listed'],
  ['stat', 'probed'],
  ['lstat', 'probed'],
  ['access', 'probed'],
  ['realpath', 'probed'],
] as const
