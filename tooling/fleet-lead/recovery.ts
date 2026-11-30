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

/**
 * A commit's object name cannot move. A symbolic ref (`HEAD`, a branch, a tag, `refs/heads/x`, `HEAD~1`) resolves to a
 * different commit in every worktree it is read in, so the branch and the patch would describe two different bases.
 */
const commit = (value: string) => {
  if (!/^[0-9a-f]{7,64}$/.test(value)) throw new Error('Expected a pinned commit id, never a symbolic ref')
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
  const base = commit(options.revision)
  return {
    base,
    commands: [
      { host: options.source.name, program: 'git', args: ['-C', worktree, 'diff', '--binary', base], stdoutFile: patch },
      { host: options.source.name, program: 'git', args: ['-C', worktree, 'branch', branch, base] },
    ],
    blocked: [
      'Preserve and verify untracked and ignored files separately; the patch contains tracked changes only.',
      'The branch and the patch share one pinned commit: whatever the worktree committed after it, and its uncommitted tracked edits, both ride in the patch.',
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
