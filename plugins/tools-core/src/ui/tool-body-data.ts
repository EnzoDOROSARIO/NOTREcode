import { Option, Schema } from 'effect'
import { fsApplyPatch, fsEdit, fsGlob, fsGrep, fsRead, fsWrite, shellOutput, shellRun } from '../contracts.ts'

/**
 * What an opened tool row shows, from the call the page passed to the `timeline.tool.body:<tool>` slot: each tool's
 * input and output decoded with that tool's own contract, never parsed by hand. A call that does not decode (an older
 * shape, a refused call) falls back to its text, so a body never hides what the call said.
 */

/** One line of a body: its gutter (a line number, `+`, `-` or nothing) and its text. */
export interface BodyLine {
  readonly gutter: string
  readonly text: string
  readonly tone: 'plain' | 'added' | 'removed' | 'muted'
}

export type ToolBody =
  | { readonly _tag: 'Lines'; readonly lines: ReadonlyArray<BodyLine>; readonly note: string }
  | { readonly _tag: 'Output'; readonly command: string; readonly stdout: string; readonly stderr: string; readonly exit: string }
  | { readonly _tag: 'Text'; readonly text: string; readonly failed: boolean }

export interface ToolCallParams {
  readonly tool: string
  readonly input: string
  readonly output: string
  readonly isError: boolean
}

const decode = <S extends Schema.Top>(schema: S, json: string): Option.Option<S['Type']> =>
  json === '' ? Option.none() : Schema.decodeUnknownOption(Schema.fromJsonString(Schema.toType(schema)))(json)

const plain = (text: string): BodyLine => ({ gutter: '', text, tone: 'plain' })

/** `fs.read` renders `12: text`: the number goes to the gutter. */
const numbered = (content: string): ReadonlyArray<BodyLine> =>
  content.split('\n').map(line => {
    const at = line.indexOf(': ')
    return at > 0 && /^\d+$/u.test(line.slice(0, at)) ? { gutter: line.slice(0, at), text: line.slice(at + 2), tone: 'plain' } : plain(line)
  })

const signed = (sign: '+' | '-', text: string): ReadonlyArray<BodyLine> =>
  text.split('\n').map(line => ({ gutter: sign, text: line, tone: sign === '+' ? 'added' : 'removed' }))

/** A patch's own lines, coloured by their first character. */
const patchLines = (patch: string): ReadonlyArray<BodyLine> =>
  patch.split('\n').map(line => {
    if (line.startsWith('+') && !line.startsWith('+++')) return { gutter: '+', text: line.slice(1), tone: 'added' }
    if (line.startsWith('-') && !line.startsWith('---')) return { gutter: '-', text: line.slice(1), tone: 'removed' }
    if (line.startsWith('***') || line.startsWith('@@')) return { gutter: '', text: line, tone: 'muted' }
    return plain(line.startsWith(' ') ? line.slice(1) : line)
  })

const exitOf = (exitCode: number | null, status: string) => (exitCode === null ? status : `exit ${exitCode}`)

const text = (call: ToolCallParams): ToolBody => ({
  _tag: 'Text',
  text: [call.input, call.output].filter(part => part !== '').join('\n\n'),
  failed: call.isError,
})

const bodies = {
  'fs.read': call => Option.map(decode(fsRead.output, call.output), read => ({ _tag: 'Lines', lines: numbered(read.content), note: read.note ?? '' })),
  'fs.write': call => Option.map(decode(fsWrite.input, call.input), write => ({ _tag: 'Lines', lines: signed('+', write.content), note: '' })),
  'fs.edit': call =>
    Option.map(decode(fsEdit.input, call.input), edit => ({
      _tag: 'Lines',
      lines: edit.edits.flatMap((change, index) => [
        ...(index === 0 ? [] : [{ gutter: '', text: '⋯', tone: 'muted' as const }]),
        ...signed('-', change.old),
        ...signed('+', change.new),
      ]),
      note: '',
    })),
  'fs.applyPatch': call => Option.map(decode(fsApplyPatch.input, call.input), patch => ({ _tag: 'Lines', lines: patchLines(patch.patch), note: '' })),
  'fs.grep': call =>
    Option.map(decode(fsGrep.output, call.output), grep => ({
      _tag: 'Lines',
      // Grouped by path in path order already: each path once, then its lines.
      lines: grep.matches.flatMap((match, index) => [
        ...(grep.matches[index - 1]?.path === match.path ? [] : [{ gutter: '', text: match.path, tone: 'muted' as const }]),
        { gutter: String(match.line), text: match.text, tone: 'plain' as const },
      ]),
      note: grep.truncated ? `Showing ${grep.matches.length} of ${grep.total} matches.` : '',
    })),
  'fs.glob': call =>
    Option.map(decode(fsGlob.output, call.output), glob => ({
      _tag: 'Lines',
      lines: glob.paths.map(plain),
      note: glob.truncated ? `Showing ${glob.paths.length} of ${glob.total} files.` : '',
    })),
  'shell.run': call =>
    Option.flatMap(decode(shellRun.input, call.input), input =>
      Option.map(decode(shellRun.output, call.output), output =>
        output._tag === 'Started'
          ? { _tag: 'Output', command: input.command, stdout: '', stderr: '', exit: `started job ${output.jobId}` }
          : { _tag: 'Output', command: input.command, stdout: output.stdout, stderr: output.stderr, exit: exitOf(output.exitCode, output.status) },
      ),
    ),
  'shell.output': call =>
    Option.map(decode(shellOutput.output, call.output), job => ({
      _tag: 'Output',
      command: job.command,
      stdout: job.stdout,
      stderr: job.stderr,
      exit: exitOf(job.exitCode, job.status),
    })),
} satisfies Readonly<Record<string, (call: ToolCallParams) => Option.Option<ToolBody>>>

const drawsBody = (tool: string): tool is keyof typeof bodies => Object.hasOwn(bodies, tool)

/** The body of one call: the tool's own when it decodes, its text otherwise (a failed call always shows its text). */
export const toolBodyOf = (call: ToolCallParams): ToolBody => {
  if (call.isError) return text(call)
  if (!drawsBody(call.tool)) return text(call)
  const build: (call: ToolCallParams) => Option.Option<ToolBody> = bodies[call.tool]
  return Option.getOrElse(build(call), () => text(call))
}

/** The tools this module draws a body for: one slot item each. */
export const bodyTools = Object.keys(bodies)
