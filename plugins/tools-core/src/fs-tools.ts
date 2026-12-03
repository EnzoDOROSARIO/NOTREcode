import { contribute, CurrentInvocation, withInvocation } from '@maocode/kernel'
import { Effect, FileSystem, Glob, Option, Path } from 'effect'
import { Base64 } from 'effect/encoding'
import {
  BinaryFile,
  EditFailed,
  FileExists,
  FileNotFound,
  FileNotRead,
  FileTooLarge,
  fsApplyPatch,
  fsEdit,
  fsGlob,
  fsGrep,
  fsMentions,
  fsRead,
  fsReadImage,
  fsWrite,
  type ImageMediaType,
  InvalidPattern,
  NotAFile,
  NotAnImage,
  type PatchChange,
  PatchFailed,
} from './contracts.ts'
import { applyEdits, editHint } from './edits.ts'
import { Fuzzy } from './fuzzy.ts'
import { isBinary, type ToolLimits } from './limits.ts'
import { applyChunks, parsePatch } from './patch.ts'
import type { ReadLedger } from './read-ledger.ts'
import { isNotFound, toFsFailure } from './fs-errors.ts'
import { makeWalker } from './walk.ts'
import type { Resolved, Resolver } from './workspace.ts'

type Step = { readonly _tag: 'Write'; readonly target: Resolved; readonly content: string } | { readonly _tag: 'Remove'; readonly target: Resolved }

interface Plan {
  readonly steps: ReadonlyArray<Step>
  readonly change: PatchChange
}

const writeStep = (target: Resolved, content: string): Step => ({ _tag: 'Write', target, content })
const removeStep = (target: Resolved): Step => ({ _tag: 'Remove', target })
const plan = (steps: ReadonlyArray<Step>, change: PatchChange): Plan => ({ steps, change })

/** The image types `fs.readImage` serves, by extension; anything else is refused before it is read. */
const imageTypes = new Map<string, typeof ImageMediaType.Type>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

const decoder = new TextDecoder()
const encoder = new TextEncoder()

const splitLines = (text: string): Array<string> => {
  const lines = text.split(/\r?\n/u)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** A pattern without `/` matches a file name at any depth, as in .gitignore and most tool UIs. */
const compileGlob = (pattern: string) => Glob.make(pattern.includes('/') ? pattern : `**/${pattern}`, { dot: true })

export const fsContributions = (options: { readonly resolve: Resolver; readonly ledger: ReadLedger; readonly limits: ToolLimits }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const walkFiles = yield* makeWalker
    const { resolve, ledger, limits } = options

    const statOf = (target: Resolved) =>
      fs.stat(target.absolute).pipe(
        Effect.map(Option.some),
        Effect.catchIf(isNotFound, () => Effect.succeed(Option.none())),
        Effect.mapError(toFsFailure(target.relative)),
      )

    const notFound = (target: Resolved, verb: string) =>
      new FileNotFound({
        path: target.relative,
        hint: `Nothing exists at ${target.relative}. Find the right path with fs.glob (pattern "${path.basename(target.relative)}") ${verb}.`,
      })

    const notAFile = (target: Resolved) =>
      new NotAFile({ path: target.relative, hint: `${target.relative} is a directory: list it with fs.glob (path "${target.relative}", pattern "*").` })

    /** Stat, size and type checks shared by every tool that reads a whole existing file. */
    const existingFile = (target: Resolved, verb: string) =>
      Effect.gen(function* () {
        const info = yield* statOf(target)
        if (Option.isNone(info)) return yield* notFound(target, verb)
        if (info.value.type === 'Directory') return yield* notAFile(target)
        const bytes = Number(info.value.size)
        if (bytes > limits.fileBytes)
          return yield* new FileTooLarge({
            path: target.relative,
            bytes,
            limit: limits.fileBytes,
            hint: 'Find the lines you need with fs.grep, or inspect it with shell.run (head, tail, sed -n).',
          })
        return info.value
      })

    const readText = (target: Resolved) =>
      Effect.gen(function* () {
        const bytes = yield* fs.readFile(target.absolute).pipe(Effect.mapError(toFsFailure(target.relative)))
        if (isBinary(bytes))
          return yield* new BinaryFile({
            path: target.relative,
            hint: 'This is a binary file; inspect it with shell.run (file, xxd, or a format-specific tool).',
          })
        return decoder.decode(bytes)
      })

    /** Writes, then records the new state as read: the writer has seen what it wrote. */
    const writeAndRecord = (target: Resolved, content: string) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(target.absolute), { recursive: true })
        yield* fs.writeFileString(target.absolute, content)
        yield* ledger.record(target.absolute, yield* fs.stat(target.absolute))
      }).pipe(Effect.mapError(toFsFailure(target.relative)))

    const requireReceipt = (target: Resolved, info: FileSystem.File.Info) =>
      Effect.gen(function* () {
        const reason = yield* ledger.check(target.absolute, info)
        if (reason === undefined) return
        return yield* new FileNotRead({
          path: target.relative,
          reason,
          hint:
            reason === 'never-read'
              ? `Read ${target.relative} with fs.read first, so the change starts from its current content.`
              : `${target.relative} changed since this thread read it. Read it again with fs.read and redo the change on the new content.`,
        })
      })

    const read = contribute(fsRead).impl({
      name: 'read',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const target = yield* resolve(input.path)
          const info = yield* existingFile(target, 'and read it')
          const lines = splitLines(yield* readText(target))
          yield* ledger.record(target.absolute, info)
          const total = lines.length
          const offset = input.offset ?? 1
          const limit = Math.min(input.limit ?? (offset < 0 ? -offset : limits.readLines), limits.readLines)
          const start = offset < 0 ? Math.max(1, total + offset + 1) : Math.max(1, offset)
          if (total === 0 || start > total) {
            return {
              path: target.relative,
              content: '',
              startLine: 0,
              endLine: 0,
              totalLines: total,
              note:
                total === 0
                  ? 'The file is empty.'
                  : `Line ${start} is past the end: the file has ${total} lines. Use offset between 1 and ${total}, or -50 for the last lines.`,
            }
          }
          const shown: Array<string> = []
          let bytes = 0
          let shortenedLines = 0
          for (let line = start; line <= Math.min(total, start + limit - 1); line++) {
            const text = lines[line - 1] ?? ''
            const shortened = text.length > limits.lineChars
            if (shortened) shortenedLines++
            const rendered = `${line}: ${shortened ? `${text.slice(0, limits.lineChars)}… (${text.length - limits.lineChars} more characters)` : text}`
            bytes += encoder.encode(rendered).length + 1
            if (bytes > limits.readBytes && shown.length > 0) break
            shown.push(rendered)
          }
          const end = start + shown.length - 1
          const notes = [
            end < total ? `Showing lines ${start}-${end} of ${total}; continue with offset ${end + 1}.` : undefined,
            shortenedLines > 0 ? `${shortenedLines} long line(s) were shortened; use fs.grep or shell.run to see them whole.` : undefined,
          ].filter(note => note !== undefined)
          return {
            path: target.relative,
            content: shown.join('\n'),
            startLine: start,
            endLine: end,
            totalLines: total,
            note: notes.length > 0 ? notes.join(' ') : null,
          }
        }),
    })

    const write = contribute(fsWrite).impl({
      name: 'write',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const target = yield* resolve(input.path)
          const info = yield* statOf(target)
          if (Option.isSome(info)) {
            if (info.value.type === 'Directory') return yield* notAFile(target)
            yield* requireReceipt(target, info.value)
          }
          yield* writeAndRecord(target, input.content)
          return { path: target.relative, bytes: encoder.encode(input.content).length, created: Option.isNone(info) }
        }),
    })

    const edit = contribute(fsEdit).impl({
      name: 'edit',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const target = yield* resolve(input.path)
          const info = yield* existingFile(target, 'and edit it, or create it with fs.write')
          yield* requireReceipt(target, info)
          const result = applyEdits(yield* readText(target), input.edits)
          if (!result.ok) return yield* new EditFailed({ path: target.relative, ...result.error, hint: editHint(result.error) })
          yield* writeAndRecord(target, result.value.content)
          return { path: target.relative, exact: result.value.exact, fuzzy: result.value.fuzzy }
        }),
    })

    const applyPatch = contribute(fsApplyPatch).impl({
      name: 'apply-patch',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const parsed = parsePatch(input.patch)
          if (parsed._tag === 'PatchSyntaxError') {
            return yield* new PatchFailed({
              path: parsed.path ?? null,
              message: parsed.message,
              hint: 'Fix the patch syntax: it starts with "*** Begin Patch", ends with "*** End Patch", and every chunk line starts with " ", "-" or "+".',
            })
          }
          const absent = (target: Resolved) =>
            Effect.gen(function* () {
              if (Option.isSome(yield* statOf(target)))
                return yield* new FileExists({
                  path: target.relative,
                  hint: `${target.relative} exists: change it with "*** Update File", or delete it first.`,
                })
            })
          // Planned in order and checked whole before the first write, so a failing hunk leaves the workspace untouched.
          const planned = yield* Effect.forEach(parsed.hunks, hunk =>
            Effect.gen(function* () {
              const target = yield* resolve(hunk.path)
              if (hunk._tag === 'Add') {
                yield* absent(target)
                return plan([writeStep(target, hunk.content)], { path: target.relative, action: 'add', movedTo: null })
              }
              if (hunk._tag === 'Delete') {
                if (input.allowDelete !== true)
                  return yield* new PatchFailed({
                    path: target.relative,
                    message: 'the patch deletes a file',
                    hint: 'Deleting needs allowDelete: true. Confirm the user wants the file gone, then retry with it.',
                  })
                yield* existingFile(target, 'before deleting it')
                return plan([removeStep(target)], { path: target.relative, action: 'delete', movedTo: null })
              }
              yield* existingFile(target, 'and update it, or create it with "*** Add File"')
              const updated = applyChunks(yield* fs.readFileString(target.absolute).pipe(Effect.mapError(toFsFailure(target.relative))), hunk.chunks)
              if (!updated.ok)
                return yield* new PatchFailed({
                  path: target.relative,
                  message: updated.message,
                  hint: `Re-read ${target.relative} with fs.read and copy the context and removed lines exactly.`,
                })
              if (hunk.moveTo === undefined) return plan([writeStep(target, updated.content)], { path: target.relative, action: 'update', movedTo: null })
              const destination = yield* resolve(hunk.moveTo)
              yield* absent(destination)
              return plan([writeStep(destination, updated.content), removeStep(target)], {
                path: target.relative,
                action: 'update',
                movedTo: destination.relative,
              })
            }),
          )
          const steps = planned.flatMap(plan => plan.steps)
          yield* Effect.forEach(steps, step =>
            step._tag === 'Write'
              ? writeAndRecord(step.target, step.content)
              : fs.remove(step.target.absolute).pipe(Effect.mapError(toFsFailure(step.target.relative))),
          )
          return { changes: planned.map(plan => plan.change) }
        }),
    })

    /** The directory a search covers, as a root-relative base for the walker. */
    const searchBase = (input: string | undefined) =>
      Effect.gen(function* () {
        const target = yield* resolve(input ?? '.')
        const info = yield* statOf(target)
        if (Option.isNone(info)) return yield* notFound(target, 'and search there')
        return { target, directory: info.value.type === 'Directory', base: target.relative === '.' ? '' : target.relative }
      })

    const relativeTo = (base: string, file: string) => (base === '' ? file : file.slice(base.length + 1))

    const glob = contribute(fsGlob).impl({
      name: 'glob',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const matcher = compileGlob(input.pattern)
          const scope = yield* searchBase(input.path)
          if (!scope.directory) return yield* notFound(scope.target, 'as a directory')
          const files = yield* walkFiles({ root: scope.target.root, base: scope.base }).pipe(Effect.mapError(toFsFailure(scope.target.relative)))
          const matched = files.filter(file => Glob.match(matcher, relativeTo(scope.base, file)))
          const limit = input.limit ?? limits.globResults
          return { paths: matched.slice(0, limit), total: matched.length, truncated: matched.length > limit }
        }),
    })

    /**
     * The composer's \`@\` completion: the same walk as fs.glob (so .gitignore, nested rules, VCS and dependency
     * directories are honoured once), then the fuzzy ranking every palette uses. The whole filtered list is counted
     * before the cap, so a client can say what it left out.
     */
    const mentions = contribute(fsMentions).impl({
      name: 'mentions',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const scope = yield* searchBase(undefined)
          if (!scope.directory) return yield* notFound(scope.target, 'as a directory')
          const files = yield* walkFiles({ root: scope.target.root, base: scope.base }).pipe(Effect.mapError(toFsFailure(scope.target.relative)))
          const ranked = Fuzzy.rank(files, input.query ?? '')
          const limit = input.limit ?? limits.mentionResults
          return { paths: ranked.slice(0, limit), total: ranked.length, truncated: ranked.length > limit }
        }),
    })

    const grep = contribute(fsGrep).impl({
      name: 'grep',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const regex = yield* Effect.try({
            try: () => new RegExp(input.pattern, input.ignoreCase === true ? 'i' : ''),
            catch: error =>
              new InvalidPattern({
                pattern: input.pattern,
                message: String(error),
                hint: 'Fix the regular expression (JavaScript syntax); escape literal characters such as ( [ . * with a backslash.',
              }),
          })
          const include = input.include === undefined ? undefined : compileGlob(input.include)
          const scope = yield* searchBase(input.path)
          const files = scope.directory
            ? (yield* walkFiles({ root: scope.target.root, base: scope.base }).pipe(Effect.mapError(toFsFailure(scope.target.relative)))).filter(
                file => include === undefined || Glob.match(include, relativeTo(scope.base, file)),
              )
            : [scope.target.relative]
          const perFile = yield* Effect.forEach(
            files,
            file =>
              Effect.gen(function* () {
                const absolute = path.join(scope.target.root, file)
                const info = yield* fs.stat(absolute)
                if (info.type !== 'File' || Number(info.size) > limits.grepFileBytes) return []
                const bytes = yield* fs.readFile(absolute)
                if (isBinary(bytes)) return []
                return splitLines(decoder.decode(bytes)).flatMap((text, index) =>
                  regex.test(text)
                    ? [{ path: file, line: index + 1, text: text.length > limits.lineChars ? `${text.slice(0, limits.lineChars)}…` : text }]
                    : [],
                )
              }).pipe(
                // A file deleted or made unreadable mid-walk is not a search failure: it simply has no matches.
                Effect.catchTag('PlatformError', () => Effect.succeed([])),
              ),
            { concurrency: 16 },
          )
          const matches = perFile.flat()
          const limit = input.limit ?? limits.grepMatches
          return { matches: matches.slice(0, limit), total: matches.length, truncated: matches.length > limit }
        }),
    })

    /**
     * One image as base64, for a client to draw. A call that names `thread` and carries no thread of its own (the web page)
     * resolves in that thread's workspace; an agent's call keeps its own, so `thread` never widens what it reaches.
     */
    const readImage = contribute(fsReadImage).impl({
      name: 'read-image',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const scoped = input.thread === undefined || invocation.scope.thread !== undefined
          const target = yield* scoped
            ? resolve(input.path)
            : resolve(input.path).pipe(withInvocation({ ...invocation, scope: { ...invocation.scope, thread: input.thread } }))
          const mediaType = imageTypes.get(path.extname(target.relative).toLowerCase())
          if (mediaType === undefined)
            return yield* new NotAnImage({ path: target.relative, hint: 'Only PNG, JPEG, WebP and GIF files are drawn; open other files with fs.read.' })
          const info = yield* existingFile(target, 'and read it')
          const bytes = yield* fs.readFile(target.absolute).pipe(Effect.mapError(toFsFailure(target.relative)))
          return { path: target.relative, mediaType, bytes: Number(info.size), base64: Base64.encode(bytes) }
        }),
    })

    return [read, readImage, write, edit, applyPatch, glob, mentions, grep]
  })
