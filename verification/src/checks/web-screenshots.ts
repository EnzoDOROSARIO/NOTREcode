import { Host } from '@maocode/host'
import { Effect, FileSystem, type PlatformError, Path } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plans/17` W7: the committed screenshots are only refreshed by hand (`MAOCODE_SCREENSHOTS=1`), so nothing said whether
 * they still matched the UI. This check runs that same suite with the same switch over a *copy* of the checkout (a
 * rewrite must never touch the shared working copy, or a person's `git status` becomes the report) and reads the
 * writer's own verdicts: every PNG it rewrote names real drift, and `kept` is the only green one
 * (`apps/web/test/screenshot-write.ts` — a rewrite means at least 0.1 % of the pixels changed).
 *
 * The comparison is per host: Chromium rasterizes fonts per OS, so a picture captured on Linux differs from the same
 * page drawn on macOS by far more than the writer's 0.1 % threshold. The committed PNGs were captured on Linux, so this
 * check runs there and skips elsewhere with that reason — a skip the report keeps, never a failure on a laptop whose
 * fonts were never the reference.
 */

/** The one suite that writes the committed web screenshots, and the switch its writer reads. */
const testFile = 'apps/web/test/web.system.test.ts'
const writerSwitch = 'MAOCODE_SCREENSHOTS'

/** The host the committed pictures were captured on: the reference its fonts are compared against. */
const pinned = 'linux'

/** A directory the copy links instead of copying: installed packages, and the two histories a checkout carries. */
const skipped = ['node_modules', '.git', '.jj']

/** One writer line: `kept <file> (0.0000)`, or `rewritten <file> (0.4312)` past the threshold. */
const writerLine = /(?:^|\s)(kept|rewritten) (\S+\.png) \(([^)]*)\)\s*$/u

/** The reporter's own colour: stripped before a line is read, since it sits between the indent and the verdict. */
const escape = '\u001b'
const color = new RegExp(`${escape}\\[[0-9;]*m`, 'gu')

/** What one run reported, per PNG: `kept` left the committed picture alone, `rewritten` wrote a new one. */
interface ScreenshotRun {
  readonly kept: ReadonlyArray<string>
  /** Each drifted picture with the writer's own detail: the changed pixel share, or why it wrote (`missing`). */
  readonly rewritten: ReadonlyArray<{ readonly name: string; readonly detail: string }>
}

/**
 * The verdict of one run, from its output alone: nothing here runs a test, so the rule that decides "the committed
 * screenshots are current" is proven by a fixture rather than by the suite this check spawns.
 */
export class WebScreenshots {
  static readonly testFile = testFile

  static verdict(output: string): ScreenshotRun {
    const kept: Array<string> = []
    const rewritten: Array<{ name: string; detail: string }> = []
    for (const line of output.split('\n')) {
      const matched = writerLine.exec(line.replace(color, ''))
      if (matched === null) continue
      const [, kind, name, detail] = matched
      if (name === undefined || detail === undefined) continue
      if (kind === 'kept') kept.push(name)
      else rewritten.push({ name, detail })
    }
    return { kept, rewritten }
  }

  /** The line a person reads when pictures drifted: each PNG, and what the writer said about it. */
  static drift(run: ScreenshotRun): string {
    return run.rewritten.map(picture => `${picture.name} (${picture.detail})`).join(', ')
  }
}

/**
 * Copies the checkout without its installed packages and histories, and links those back: the copy runs the packages
 * the checkout has installed, and every PNG the writer rewrites lands in the copy.
 */
const copyTree = (options: {
  readonly from: string
  readonly to: string
}): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(options.to, { recursive: true })
    const entries = yield* fs.readDirectoryEntries(options.from)
    yield* Effect.forEach(
      entries,
      entry => {
        const source = path.join(options.from, entry.name)
        const target = path.join(options.to, entry.name)
        if (skipped.includes(entry.name)) return entry.type === 'Directory' ? fs.symlink(source, target) : Effect.void
        if (entry.type === 'Directory') return copyTree({ from: source, to: target })
        // A symbolic link the checkout itself carries is not this check's business: the report names files it wrote, and
        // a link to nothing would fail the copy for a reason the check cannot explain.
        return entry.type === 'File' ? fs.copyFile(source, target) : Effect.void
      },
      { concurrency: 8 },
    )
  })

export const webScreenshots: Check = {
  id: 'web/screenshots-current',
  title: 'The committed web screenshots still match the UI the checkout draws',
  cost: 'machine',
  slow: true,
  ledger: 'W7',
  requires: {
    platforms: [pinned],
    note: `the committed PNGs were captured on ${pinned}; Chromium rasterizes fonts per OS, so another host would rewrite every picture for a reason no fix explains (run it there to read the drift line by line)`,
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      // A copy, never the checkout: `MAOCODE_SCREENSHOTS=1` writes every picture it does not keep.
      const copy = yield* Commands.tempDirectory('maocode-web-screenshots-')
      yield* Commands.asCheck(copyTree({ from: context.repoRoot, to: copy }), 'could not copy the checkout for the screenshot run')
      const result = yield* Commands.run({
        // The checkout's own vitest, run in the copy: `pnpm exec` would reinstall the workspace it is started in.
        command: (yield* Host).execPath,
        args: [path.join(context.repoRoot, 'node_modules', 'vitest', 'vitest.mjs'), 'run', testFile, '--project', 'system'],
        cwd: copy,
        env: { [writerSwitch]: '1' },
        timeoutMs: 600_000,
      })
      const output = `${result.stdout}\n${result.stderr}`
      const reported = WebScreenshots.verdict(output)
      yield* Checks.requireThat(
        result.exitCode === 0,
        `${testFile} exited ${String(result.exitCode)} with ${writerSwitch}=1: the pictures it kept are only evidence once the suite itself passes`,
        Checks.tail(result.stdout, result.stderr),
      )
      yield* Checks.requireThat(
        reported.kept.length + reported.rewritten.length > 0,
        `no picture was reported: ${writerSwitch}=1 did not reach the writer, so this run proved nothing`,
        Checks.quote(output, 12),
      )
      yield* Checks.requireThat(
        reported.rewritten.length === 0,
        `${String(reported.rewritten.length)} committed screenshot(s) drifted from the UI: ${WebScreenshots.drift(reported)}`,
        [
          ...reported.rewritten.map(picture => `${picture.name}: ${picture.detail}`),
          `→ refresh them on ${pinned}: ${writerSwitch}=1 pnpm exec vitest run ${testFile}`,
        ].join('\n'),
      )
      return Checks.passed(
        `all ${String(reported.kept.length)} committed screenshots are the UI this checkout draws`,
        Checks.quote(reported.kept.map(name => `kept ${name}`).join('\n'), 8),
      )
    }),
}
