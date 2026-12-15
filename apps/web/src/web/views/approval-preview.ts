import { PortablePaths } from '@notrecode/host/paths'
import { Schema } from 'effect'

/**
 * What the approval card reads first, as Claude Code's and Codex's prompts lead (owner round 38, item 2): the action and
 * its target ("Write notes.txt", "Run pnpm test"), how risky it is in one quiet phrase, and the lines that will change
 * (`+`/`-` for a write, an edit or a patch, `$` for a command). Pure, so every tool's reading is a unit test.
 */

export interface PreviewLine {
  readonly sign: '+' | '-' | '$' | ' '
  readonly text: string
}

export interface ApprovalReading {
  /** The action ("Write", "Run"), or the tool's own title when it is not one this card knows. */
  readonly verb: string
  /** What the verb acts on in general ("a file", "a command"), for a reader who may not see the target (D24). */
  readonly noun: string
  /** What it acts on, short: the file relative to the project, the command line, the patched files. */
  readonly target: string
  /** One quiet phrase when the call is more than an edit inside the project; `null` otherwise. */
  readonly risk: string | null
  readonly lines: ReadonlyArray<PreviewLine>
}

const Call = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(Schema.String),
  edits: Schema.optionalKey(Schema.Array(Schema.Struct({ old: Schema.String, new: Schema.String }))),
  patch: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.String),
  jobId: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
})
const decodeCall = Schema.decodeUnknownOption(Call)
const Fields = Schema.Record(Schema.String, Schema.Json)
const decodeFields = Schema.decodeUnknownOption(Fields)

/**
 * A path a person can read at a glance: relative to the project when it is inside it, else its last two folders after
 * an ellipsis when it is longer than that (a temp directory is ninety characters of noise).
 */
export const shortPath = (options: { readonly path: string; readonly cwd?: string | null }): string => {
  const { path, cwd } = options
  if (cwd !== undefined && cwd !== null && cwd !== '' && PortablePaths.isAbsolute(path)) {
    const inside = PortablePaths.relativeInside(path, cwd)
    if (inside !== undefined && inside !== '') return inside
  }
  if (!PortablePaths.isAbsolute(path)) return path
  const parts = path.split(/[\\/]/u).filter(part => part !== '')
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join('/')}`
}

/** A file's last newline ends its last line; it is not one more empty line to approve. */
const lines = (text: string, sign: PreviewLine['sign']): ReadonlyArray<PreviewLine> =>
  (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').map(line => ({ sign, text: line }))

/** A path that leaves the project: absolute outside the working directory, or climbing out of it. */
const outside = (path: string, cwd: string | null) =>
  /(?:^|[\\/])\.\.[\\/]/u.test(path) || (PortablePaths.isAbsolute(path) && (cwd === null || PortablePaths.relativeInside(path, cwd) === undefined))

/** Commands that lose work no undo brings back. */
const destructive = /\brm\s+-[a-z]*[rf]|\bgit\s+(push\s+.*--force|reset\s+--hard|clean\s+-[a-z]*f)|\bsudo\b|\bmkfs\b|\bdd\s+if=/u

const scalar = (value: typeof Schema.Json.Type): string => (typeof value === 'string' ? value : JSON.stringify(value))

/** A unified diff's lines, signed as they read: `+`/`-` for a change, the headers and context unsigned. */
const diffLines = (diff: string): ReadonlyArray<PreviewLine> =>
  (diff.endsWith('\n') ? diff.slice(0, -1) : diff).split('\n').map((line): PreviewLine => {
    if (line.startsWith('+') && !line.startsWith('+++')) return { sign: '+', text: line.slice(1) }
    if (line.startsWith('-') && !line.startsWith('---')) return { sign: '-', text: line.slice(1) }
    return { sign: ' ', text: line }
  })

/**
 * Any other tool's arguments: a `diff` reads as the change it makes, a `command` as the line it runs, the rest as
 * key-values. The names are the arguments' own, whatever tool or CLI sends them (Codex's `file_change` and `shell`).
 */
const genericLines = (input: typeof Schema.Json.Type): ReadonlyArray<PreviewLine> => {
  const fields = decodeFields(input)
  if (fields._tag === 'None') return []
  const diff = fields.value['diff']
  if (typeof diff === 'string' && diff !== '') return diffLines(diff)
  const command = fields.value['command']
  const [first = '', ...rest] = typeof command === 'string' ? command.split('\n') : []
  const ran: ReadonlyArray<PreviewLine> = first === '' ? [] : [{ sign: '$', text: first }, ...rest.map(line => ({ sign: ' ' as const, text: line }))]
  return [
    ...ran,
    ...Object.entries(fields.value)
      .filter(([key]) => ran.length === 0 || key !== 'command')
      .flatMap(([key, value]) => lines(`${key}: ${scalar(value)}`, ' ')),
  ]
}

export const describeApproval = (options: {
  readonly operation: string
  /** The tool's own title ("Fixture journal"), for a call this card has no verb for. */
  readonly label: string
  readonly input: typeof Schema.Json.Type
  readonly cwd: string | null
}): ApprovalReading => {
  const { operation, cwd } = options
  // D24: a call a person may not approve arrives as the marker; it previews nothing.
  if (typeof options.input === 'string') return { ...describeApproval({ ...options, input: {} }), target: '', risk: null, lines: [] }
  const call = decodeCall(options.input)
  const fields = call._tag === 'Some' ? call.value : {}
  const path = fields.path === undefined ? '' : shortPath({ path: fields.path, cwd })
  const pathRisk = fields.path !== undefined && outside(fields.path, cwd) ? 'Outside the project' : null
  switch (operation) {
    case 'fs.write':
      return { verb: 'Write', noun: 'a file', target: path, risk: pathRisk, lines: fields.content === undefined ? [] : lines(fields.content, '+') }
    case 'fs.edit':
      return {
        verb: 'Edit',
        noun: 'a file',
        target: path,
        risk: pathRisk,
        lines: (fields.edits ?? []).flatMap(edit => [...lines(edit.old, '-'), ...lines(edit.new, '+')]),
      }
    case 'fs.applyPatch': {
      const patch = fields.patch ?? ''
      const files = [...patch.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gmu)]
      const deletes = files.some(match => match[1] === 'Delete')
      const climbs = files.some(match => outside(match[2]?.trim() ?? '', cwd))
      return {
        verb: 'Patch',
        noun: 'files',
        target: files.map(match => shortPath({ path: match[2]?.trim() ?? '', cwd })).join(', '),
        risk: deletes ? 'Deletes files' : climbs ? 'Outside the project' : null,
        lines: patch
          .split('\n')
          .filter(line => line !== '*** Begin Patch' && line !== '*** End Patch')
          .map((line): PreviewLine => {
            if (line.startsWith('+')) return { sign: '+', text: line.slice(1) }
            if (line.startsWith('-')) return { sign: '-', text: line.slice(1) }
            return { sign: ' ', text: line.replace(/^\*\*\* /u, '') }
          }),
      }
    }
    case 'shell.run':
    case 'processes.start':
    case 'processes.restart': {
      const command = fields.command ?? ''
      const [first = '', ...rest] = command.split('\n')
      return {
        verb: operation === 'shell.run' ? 'Run' : operation === 'processes.start' ? 'Start' : 'Restart',
        noun: operation === 'shell.run' ? 'a command' : 'a process',
        target: operation === 'shell.run' ? first : (fields.name ?? first),
        risk: destructive.test(command) ? 'Deletes files' : 'Runs a command',
        lines: command === '' ? [] : [{ sign: '$', text: first }, ...rest.map(line => ({ sign: ' ' as const, text: line }))],
      }
    }
    case 'shell.kill':
      return { verb: 'Stop', noun: 'a job', target: fields.jobId ?? '', risk: null, lines: [] }
    case 'processes.stop':
      return { verb: 'Stop', noun: 'a process', target: fields.name ?? '', risk: null, lines: [] }
    default:
      return {
        verb: options.label,
        noun: '',
        target: '',
        risk: fields.url !== undefined || operation.startsWith('web.') ? 'Network' : null,
        lines: genericLines(options.input),
      }
  }
}
