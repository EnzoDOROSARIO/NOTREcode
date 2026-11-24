import { type ColorDepth, detectColorDepth } from './render/style.ts'

export interface TuiArguments {
  /** A server (`mao serve`) to drive instead of the local runtime. */
  readonly url: string | undefined
  /** Read from the environment variable `--token-env` names (default `MAOCODE_TOKEN`), never from argv, so `ps` never shows it. */
  readonly token: string | undefined
  readonly home: string | undefined
  readonly project: string | undefined
  /** `--color`, else what `NO_COLOR`, `COLORTERM` and `TERM` say. */
  readonly color: ColorDepth
  readonly mouse: boolean
  readonly measure: boolean
}

export type Parsed =
  | { readonly _tag: 'Run'; readonly options: TuiArguments }
  | { readonly _tag: 'Help' }
  | { readonly _tag: 'Invalid'; readonly message: string }

export const usage = `maocode TUI

  mao tui [--url <server>] [--token-env NAME] [--home DIR] [--project DIR]
          [--color auto|truecolor|256|16|none] [--mouse] [--measure]

  --url        drive a server started with \`mao serve\` (token from $MAOCODE_TOKEN or --token-env)
  --color      color depth; auto reads NO_COLOR, COLORTERM and TERM
  --mouse      wheel scrolling and clicks (turns off the terminal's own text selection)
  --measure    draw until connected, print startup timings as JSON on stderr, exit`

const colorDepths: ReadonlyArray<string> = ['truecolor', '256', '16', 'none']

const isColorDepth = (value: string): value is ColorDepth => colorDepths.includes(value)

/** Parses `mao tui` flags. Unknown flags are an error that names the flag and shows the usage. */
export const parseArguments = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>): Parsed => {
  let url: string | undefined
  let tokenEnv = 'MAOCODE_TOKEN'
  let home: string | undefined
  let project: string | undefined
  let color: ColorDepth | undefined
  let mouse = false
  let measure = false
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index] ?? ''
    const value = () => {
      index += 1
      return argv[index]
    }
    switch (flag) {
      case '-h':
      case '--help':
        return { _tag: 'Help' }
      case '--mouse':
        mouse = true
        continue
      case '--measure':
        measure = true
        continue
      case '--url':
      case '--token-env':
      case '--home':
      case '--project':
      case '--color': {
        const given = value()
        if (given === undefined || given.startsWith('--')) return { _tag: 'Invalid', message: `${flag} needs a value.` }
        if (flag === '--url') url = given
        if (flag === '--token-env') tokenEnv = given
        if (flag === '--home') home = given
        if (flag === '--project') project = given
        if (flag === '--color') {
          if (given === 'auto') continue
          if (!isColorDepth(given)) return { _tag: 'Invalid', message: `--color takes auto, truecolor, 256, 16 or none, not ${given}.` }
          color = given
        }
        continue
      }
      default:
        return { _tag: 'Invalid', message: `Unknown argument ${flag}.` }
    }
  }
  const token = env[tokenEnv]
  if (url !== undefined && (token === undefined || token === ''))
    return {
      _tag: 'Invalid',
      message: `--url needs a token: set ${tokenEnv} to a token from the server's server.tokens (or name another variable with --token-env).`,
    }
  return { _tag: 'Run', options: { url, token, home, project, color: color ?? detectColorDepth(env), mouse, measure } }
}
