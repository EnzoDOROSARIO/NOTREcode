import type { EvalTask } from './options.ts'

const shell = (command: string) => ({ toolCalls: [{ id: 'c1', name: 'shell_run', params: { command } }] })

/**
 * The first task set: small, deterministic, scored by exact file contents, each with the transcript a dry run replays.
 * In-place edits use `sed -i.bak` and drop the backup, so one command runs the same on macOS and Linux.
 */
export const builtinTasks: ReadonlyArray<EvalTask> = [
  {
    id: 'create-file',
    title: 'Create a file with exact contents',
    prompt: 'Create hello.txt containing exactly one line: hello world',
    files: {},
    scorers: [{ type: 'file-equals', path: 'hello.txt', content: 'hello world\n' }],
    tokenGuess: { input: 15_000, output: 500 },
    script: [shell("printf 'hello world\\n' > hello.txt"), { text: ['Created hello.txt.'] }],
  },
  {
    id: 'bump-version',
    title: 'Bump a version and change nothing else',
    prompt: 'Bump the version in package.json from 1.0.0 to 1.1.0. Change nothing else.',
    files: { 'package.json': '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n' },
    scorers: [{ type: 'file-equals', path: 'package.json', content: '{\n  "name": "demo",\n  "version": "1.1.0"\n}\n' }],
    tokenGuess: { input: 20_000, output: 800 },
    script: [shell('sed -i.bak \'s/"1.0.0"/"1.1.0"/\' package.json && rm package.json.bak'), { text: ['Bumped package.json to 1.1.0.'] }],
  },
  {
    id: 'fix-typo',
    title: 'Fix one typo in a README',
    prompt: 'README.md has a typo in its first word. Fix it and change nothing else.',
    files: { 'README.md': 'Teh quick start.\n\nRun the demo.\n' },
    scorers: [{ type: 'file-equals', path: 'README.md', content: 'The quick start.\n\nRun the demo.\n' }],
    tokenGuess: { input: 20_000, output: 800 },
    script: [shell("sed -i.bak 's/^Teh /The /' README.md && rm README.md.bak"), { text: ['Fixed the typo.'] }],
  },
]
