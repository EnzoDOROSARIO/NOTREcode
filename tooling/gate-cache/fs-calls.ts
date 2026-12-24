/**
 * What each `node:fs` call says about the path it names, one row per call: the callback form, its `Sync` twin and the one
 * in `fs.promises` share it. Shared by the recorder of a gate's reads (`record-reads.ts`) and the one of a test file's
 * (`tooling/vitest/trace-reads.ts`).
 *
 * - `read`: its content was read. `listed`: its folder was listed. `probed`: it was only asked about (exists, stat, where a
 *   link leads), also when it is not there yet.
 * - `taken`: its content, or everything below it, can now be read at another path (a copy, a link, a move).
 * - `matched`: a pattern was matched against the folders below its fixed part.
 * - `written`: the call says nothing about a path's content, but hands on what it writes.
 * - `quiet`: it takes a descriptor an earlier call opened, or only creates, removes or marks a path.
 *
 * A call without a row is one nobody looked at: both recorders treat it as a read they cannot see.
 */
const calls = {
  readFile: 'read',
  createReadStream: 'read',
  open: 'read',
  openAsBlob: 'read',
  readdir: 'listed',
  opendir: 'listed',
  exists: 'probed',
  stat: 'probed',
  lstat: 'probed',
  statfs: 'probed',
  access: 'probed',
  realpath: 'probed',
  readlink: 'probed',
  watch: 'probed',
  watchFile: 'probed',
  copyFile: 'taken',
  cp: 'taken',
  link: 'taken',
  symlink: 'taken',
  rename: 'taken',
  glob: 'matched',
  writeFile: 'written',
  appendFile: 'written',
  write: 'written',
  writev: 'written',
  createWriteStream: 'quiet',
  read: 'quiet',
  readv: 'quiet',
  close: 'quiet',
  fstat: 'quiet',
  fsync: 'quiet',
  fdatasync: 'quiet',
  ftruncate: 'quiet',
  futimes: 'quiet',
  fchmod: 'quiet',
  fchown: 'quiet',
  mkdir: 'quiet',
  mkdtemp: 'quiet',
  mkdtempDisposable: 'quiet',
  rm: 'quiet',
  rmdir: 'quiet',
  unlink: 'quiet',
  unwatchFile: 'quiet',
  truncate: 'quiet',
  chmod: 'quiet',
  lchmod: 'quiet',
  chown: 'quiet',
  lchown: 'quiet',
  utimes: 'quiet',
  lutimes: 'quiet',
} as const

export type ReadKind = 'read' | 'listed' | 'probed'
export type CallKind = (typeof calls)[keyof typeof calls] | 'unknown'

const kinds: ReadonlyMap<string, CallKind> = new Map(Object.entries(calls))

/** The functions among the names `fs` or `fs.promises` exports, each with its kind. Classes, all capitalized, open files through these. */
const kindsOf = (exported: ReadonlyArray<string>) =>
  exported
    .filter(name => /^[a-z]/u.test(name) && name !== 'constants' && name !== 'promises')
    .map(name => ({ name, kind: kinds.get(name.replace(/Sync$/u, '')) ?? ('unknown' as const) }))

/** What a call names first: a path, a `file:` URL, a path as bytes, or a descriptor whose file an earlier call named. */
export type Target = string | URL | number | Uint8Array | undefined

/** The path a call named, as it spelled it; `undefined` for a descriptor. */
const spelled = (target: Target) => {
  if (target instanceof Uint8Array) return new TextDecoder().decode(target)
  if (target instanceof URL) return target.protocol === 'file:' ? decodeURIComponent(target.pathname) : undefined
  return typeof target === 'string' ? target : undefined
}

/**
 * The path a `taken` call takes from, absolute but not normalized. A relative symlink target starts at the real folder of
 * the link (`realFolder`), every other relative path at `cwd`.
 */
const takenFrom = (input: {
  readonly name: string
  readonly args: ReadonlyArray<Target>
  readonly cwd: string
  readonly realFolder: (path: string) => string
}) => {
  const source = spelled(input.args[0])
  if (source === undefined || source.startsWith('/')) return source
  if (!input.name.startsWith('symlink')) return `${input.cwd}/${source}`
  const link = spelled(input.args[1]) ?? ''
  const slash = link.lastIndexOf('/')
  const folder = slash === -1 ? input.cwd : slash === 0 ? '/' : link.slice(0, slash)

  return `${input.realFolder(folder.startsWith('/') ? folder : `${input.cwd}/${folder}`)}/${source}`
}

/** The part of a glob pattern before its first wildcard: the folder the match starts in. */
const fixedPart = (pattern: string) => {
  const parts = pattern.split('/')
  const wild = parts.findIndex(part => /[*?[\]{}()!+@\\]/u.test(part))

  return parts.slice(0, wild === -1 ? -1 : wild).join('/') || (pattern.startsWith('/') ? '/' : '.')
}

export const FsCalls = { fixedPart, kindsOf, spelled, takenFrom } as const
