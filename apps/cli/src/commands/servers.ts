import { configGet, configSet, configUnset } from '@maocode/config/contracts'
import { secretsRemove, secretsSet } from '@maocode/runtime-contracts/secret-backends'
import { WebUrl } from '@maocode/web-app/contracts'
import { WebServer } from '@maocode/web-app/settings'
import { Effect, Option, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { confirm } from '../confirm.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import type { CliServices } from '../shared-runtime.ts'
import { decodeServers, serversConfigKey, type ConfiguredServer } from '../servers-config.ts'

/** The server answers the one-time code with the browser session token that replaces it. */
const Redeemed = Schema.Struct({ token: Schema.String, participant: Schema.Unknown, expiresAt: Schema.Int })

/** The refusal the served page gets: a message and the one next step, never echoed back into a credential. */
const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.optionalKey(Schema.String) })

/** A login link carries its code after `#login=`; a bare code is accepted too, so both `mao web login` shapes work. */
const codeOf = (value: string) => {
  const marker = '#login='
  const at = value.indexOf(marker)
  if (at === -1) return { url: value, code: undefined }
  const code = value.slice(at + marker.length)
  return { url: value.slice(0, at), code: code.length === 0 ? undefined : code }
}

/** The `secret:ALIAS` a server's token is stored under: one namespace `mao servers` owns, derived from the name. */
const aliasOf = (name: string): string => `SERVER_${name.toUpperCase().replace(/[^A-Z0-9_]/gu, '_')}`

const unreachable = (url: string, error: { readonly message: string }) =>
  cliErrors.failure(
    `could not reach ${url}: ${error.message}`,
    'Check the address and that `mao serve` listens there; on another machine, `mao doctor --remote-url <url>` says what answers.',
    'server_unreachable',
  )

/**
 * Redeems the one-time code a server minted (`mao web login`, or the link `mao serve` prints) for a session token. The
 * token is a credential: it is stored through `secrets.set` and never printed, returned or logged.
 */
const redeem = (options: { readonly url: string; readonly code: string }) =>
  Effect.gen(function* () {
    const url = yield* Schema.decodeUnknownEffect(WebUrl)(options.url).pipe(
      Effect.mapError(error =>
        cliErrors.failure(
          `${options.url} is not an http(s) URL: ${error.message}`,
          'Pass the address `mao serve` printed, like http://127.0.0.1:7340 or https://box.tail1234.ts.net:7340.',
          'invalid_value',
        ),
      ),
    )
    const origin = new URL(url).origin
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${origin}/web/login`).pipe(
      // The route accepts a code only from its own origin (a cross-site page must not redeem one it learned).
      HttpClientRequest.setHeader('origin', origin),
      HttpClientRequest.setHeader('accept', 'application/json'),
      HttpClientRequest.bodyJsonUnsafe({ code: options.code }),
    )
    const response = yield* client.execute(request).pipe(Effect.mapError(error => unreachable(origin, error)))
    const body = yield* response.text.pipe(Effect.mapError(error => unreachable(origin, error)))
    if (response.status !== 200) {
      const refusal = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(Refusal))(body))
      return yield* cliErrors.failure(
        refusal === undefined ? `${origin} refused the code with HTTP ${String(response.status)}` : `${origin} refused the code: ${refusal.error}`,
        refusal?.hint ??
          'Run `mao web login` on the server (or read the one-use link `mao serve` printed) and pass its `#login=` code again; a code works once and expires after ten minutes.',
        'invalid_value',
      )
    }
    const redeemed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Redeemed))(body).pipe(
      Effect.mapError(() =>
        cliErrors.failure(
          `${origin} answered something other than a session token`,
          'The server and this command must run the same version; restart `mao serve` and retry.',
        ),
      ),
    )
    return { origin, token: redeemed.token }
  }).pipe(Effect.provide(FetchHttpClient.layer))

/** The `web-app.servers` value as the config reported it, an absent setting being none. */
const configured = (kernel: CliServices['kernel']): Effect.Effect<ReadonlyArray<ConfiguredServer>, CliFailure> =>
  kernel.invoke(configGet, { key: serversConfigKey }).pipe(
    Effect.mapError(cliErrors.renderError),
    Effect.flatMap(found => decodeServers(found.settings[0]?.value)),
  )

const haveServers = (kernel: CliServices['kernel'], servers: ReadonlyArray<ConfiguredServer>): Effect.Effect<void, CliFailure> =>
  servers.length === 0
    ? kernel.invoke(configUnset, { key: serversConfigKey }).pipe(Effect.mapError(cliErrors.renderError), Effect.asVoid)
    : kernel
        .invoke(configSet, {
          key: serversConfigKey,
          value: servers.map(entry => ({ name: entry.name, url: entry.url, token: entry.token })),
        })
        .pipe(Effect.mapError(cliErrors.renderError), Effect.asVoid)

interface AddOptions {
  readonly name: string
  /** The address `mao serve` printed, or its whole `#login=` link. */
  readonly url: string
  readonly code: string | undefined
  readonly replace: boolean
}

/** `mao servers add <name> <url> --code <code>`: redeem the server's one-time code, store the token, record the server. */
const add = (options: AddOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const link = codeOf(options.url)
        const code = options.code ?? link.code
        if (code === undefined || code.length === 0)
          return yield* cliErrors.failure(
            'no one-time code was given',
            'Run `mao web login` on the server (or read the link `mao serve` printed), then pass its `#login=` code with --code <code>.',
            'missing_required',
          )
        const current = yield* configured(kernel)
        const existing = current.find(entry => entry.name === options.name)
        if (existing !== undefined) {
          if (!options.replace)
            return yield* cliErrors.failure(
              `a server is already named ${options.name}`,
              `Remove it with \`mao servers remove ${options.name} --yes\`, or pair it again with --replace.`,
              'invalid_value',
            )
        }
        const redeemed = yield* redeem({ url: link.url, code })
        const alias = aliasOf(options.name)
        const validatedUrl = yield* Schema.decodeUnknownEffect(WebUrl)(redeemed.origin).pipe(
          Effect.mapError(() =>
            cliErrors.failure(`${redeemed.origin} is not an http(s) URL`, 'Pass the address `mao serve` printed, like http://127.0.0.1:7340.', 'invalid_value'),
          ),
        )
        // Validated before the secret is written, so a bad name or URL leaves nothing behind.
        yield* Schema.decodeUnknownEffect(WebServer)({ name: options.name, url: validatedUrl, token: `secret:${alias}` }).pipe(
          Effect.mapError(error =>
            cliErrors.failure(
              `${options.name} is not a server name maocode can store: ${error.message}`,
              'Use 1-80 letters, digits, spaces, dots, dashes or underscores.',
              'invalid_value',
            ),
          ),
        )
        const stored = yield* kernel
          .invoke(secretsSet, { value: Redacted.make(redeemed.token), alias, replace: true })
          .pipe(Effect.mapError(cliErrors.renderError))
        const next: ReadonlyArray<ConfiguredServer> = [
          ...current.filter(entry => entry.name !== options.name),
          { name: options.name, url: validatedUrl, token: stored.reference },
        ]
        yield* kernel
          .invoke(configSet, { key: serversConfigKey, value: next.map(entry => ({ name: entry.name, url: entry.url, token: entry.token })) })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          { name: options.name, url: validatedUrl, reference: stored.reference },
          Effect.gen(function* () {
            yield* out.line(`paired ${options.name} · ${validatedUrl}`)
            yield* out.status(`token stored as ${stored.reference} in ${stored.store}; use it with \`--server ${options.name}\``)
          }),
        )
      }),
    // Only the config capability: these commands edit this installation's setting and secret store.
    { capabilities: ['config'] },
  )

/** `mao servers list`: the servers this installation knows, their addresses, never their tokens. */
const list = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const servers = yield* configured(kernel)
        yield* render(
          { servers: servers.map(entry => ({ name: entry.name, url: entry.url })) },
          servers.length === 0
            ? out.line('no server paired; pair one with `mao servers add <name> <url> --code <code>`')
            : Effect.forEach(servers, entry => out.line(`${entry.name}\t${entry.url}`), { discard: true }),
        )
      }),
    { capabilities: ['config'] },
  )

interface RemoveOptions {
  readonly name: string
  readonly yes: boolean
}

/** `mao servers remove <name> --yes`: forget the server and delete the secret its token lived in. */
const remove = (options: RemoveOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const current = yield* configured(kernel)
        const found = current.find(entry => entry.name === options.name)
        if (found === undefined)
          return yield* cliErrors.failure(
            `no server is named ${options.name}`,
            current.length === 0 ? 'No server is paired; `mao servers list` prints none.' : `Paired servers: ${current.map(entry => entry.name).join(', ')}.`,
            'not_found',
          )
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Forget ${options.name} (${found.url}) and delete its stored token?`,
          unattended: {
            message: `removing ${options.name} needs --yes when nobody can be asked (stdin is not a terminal, or --json)`,
            hint: `Run \`mao servers remove ${options.name} --yes\` to forget it and delete its token.`,
          },
        })
        if (!accepted) return yield* cliErrors.failure(`${options.name} was not removed`, 'Nothing changed. Run the command again when you want it gone.')
        const next = current.filter(entry => entry.name !== options.name)
        yield* haveServers(kernel, next)
        const stillReferenced = next.some(entry => entry.token === found.token)
        // `false` means the secret was already gone: the server is forgotten either way, and the line says which happened.
        const secretDeleted = stillReferenced
          ? false
          : yield* kernel.invoke(secretsRemove, { alias: found.token.replace(/^secret:/u, ''), confirm: true }).pipe(
              Effect.as(true),
              Effect.catchTag('SecretNotFound', () => Effect.succeed(false)),
              Effect.mapError(cliErrors.renderError),
            )
        yield* render(
          { name: options.name, removed: true },
          out.line(
            `removed ${options.name}${stillReferenced ? '; its token is still referenced by another server' : secretDeleted ? '; its token is deleted' : '; its token was already gone'}`,
          ),
        )
      }),
    { capabilities: ['config'] },
  )

/** `mao servers`: pair a remote server with a one-time code, list them, remove one. */
export const servers = { add, list, remove }
