import type { Host } from './config.ts'

const token = (value: string) => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) || value.includes('..') || value.endsWith('.')) {
    throw new Error('Expected a safe nonempty token')
  }
  return value
}

const path = (value: string) => {
  if (!value.startsWith('/') || /[\0\r\n]/.test(value)) throw new Error('Expected an absolute path without control characters')
  return value
}

/** Preservation only; resumption is blocked until all listed steps are verified. */
export const planRescue = (options: {
  readonly source: Host
  readonly worktree: string
  readonly patch: string
  readonly branch: string
  readonly revision: string
}) => {
  const worktree = path(options.worktree)
  const patch = path(options.patch)
  const branch = token(options.branch)
  const revision = token(options.revision)
  return {
    commands: [
      { host: options.source.name, program: 'git', args: ['-C', worktree, 'diff', '--binary', 'HEAD'], stdoutFile: patch },
      { host: options.source.name, program: 'git', args: ['-C', worktree, 'branch', branch, revision] },
    ],
    blocked: [
      'Preserve and verify untracked and ignored files separately; the patch contains tracked changes only.',
      'Transfer and verify the branch and patch on the destination, then apply the patch and verify the worktree before resuming.',
    ],
  }
}

const xml = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')

/** Render a launch agent; installation, bootstrap and service verification remain caller responsibilities. */
export const renderKeepAlive = (options: {
  readonly label: string
  readonly program: string
  readonly args: readonly string[]
  readonly workingDirectory: string
  readonly stdout: string
  readonly stderr: string
}): string => {
  const label = token(options.label)
  const values = [path(options.program), ...options.args]
  if (
    values.some(value =>
      Array.from(value).some(character => {
        const code = character.charCodeAt(0)
        return code < 32 && code !== 9 && code !== 10 && code !== 13
      }),
    )
  )
    throw new Error('Invalid plist control character')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>Label</key><string>${xml(label)}</string>\n<key>ProgramArguments</key><array>${values.map(value => `<string>${xml(value)}</string>`).join('')}</array>\n<key>WorkingDirectory</key><string>${xml(path(options.workingDirectory))}</string>\n<key>StandardOutPath</key><string>${xml(path(options.stdout))}</string>\n<key>StandardErrorPath</key><string>${xml(path(options.stderr))}</string>\n<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>\n</dict></plist>\n`
}
