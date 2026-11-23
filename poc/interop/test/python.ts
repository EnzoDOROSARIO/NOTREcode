import { execFile } from 'node:child_process'
import { Effect } from 'effect'
import { pythonDir } from '../src/python-plugins.ts'

export class PythonFailed extends Error {}

/** Runs a Python script from src/python with the SDK on its path; resolves its stdout. */
export const runPython = (options: { readonly args: ReadonlyArray<string>; readonly stdin?: string }) =>
  Effect.callback<string, PythonFailed>(resume => {
    const child = execFile('python3', [...options.args], { cwd: pythonDir, env: { ...process.env, PYTHONPATH: pythonDir } }, (error, stdout, stderr) =>
      resume(error ? Effect.fail(new PythonFailed(`${error.message}\n${stderr}`)) : Effect.succeed(stdout)),
    )
    child.stdin?.end(options.stdin ?? '')
  })

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
