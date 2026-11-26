import { Cause, Effect, Exit, FileSystem, Option, Path, Schema, type Scope } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ProjectRefused, type ProjectRuntimesShape, type ProjectRuntimeServices } from './projects.ts'

/** `?project=<absolute path>`: every request names the project whose runtime serves it. */
const projectOf = (url: string): string | undefined => {
  const requested = new URL(url, 'http://127.0.0.1').searchParams.get('project')
  return requested === null || requested.trim() === '' ? undefined : requested
}

const respond = (status: number, body: Schema.Json) => HttpServerResponse.jsonUnsafe(body, { status })

const missingProject = respond(400, { error: 'missing ?project=<absolute path>', hint: 'connect with ?project=<path>' })

const statusOf = (error: ProjectRefused): number => {
  switch (error.reason) {
    case 'over-cap':
      return 503
    case 'not-hosted':
      return 404
    case 'invalid-project':
      return 400
    case 'boot-failed':
      return 500
  }
}

const refusal = (cause: Cause.Cause<ProjectRefused>) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () =>
      respond(500, {
        error: 'the shared server could not start that project',
        hint: 'Run `mao` in the project directory to see the configuration error, or set cli.sharedServer off to run in-process.',
      }),
    onSome: error => respond(statusOf(error), { error: error.message, hint: error.hint }),
  })

/**
 * Resolves the project a request names: a project path is untrusted client input, so it must be absolute, exist and be
 * a directory (never boot a runtime for a file), and it is canonicalized so two spellings share one runtime.
 */
const canonicalProject = (requested: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const refuse = (message: string) =>
      new ProjectRefused({
        reason: 'invalid-project',
        message,
        hint: 'Send ?project=<absolute path of a directory>; the shared server boots a runtime per project it hosts.',
      })
    if (!path.isAbsolute(requested)) return yield* refuse(`${requested} is not an absolute path`)
    const resolved = yield* fs.realPath(requested).pipe(Effect.mapError(() => refuse(`${requested} does not exist`)))
    const info = yield* fs.stat(resolved).pipe(Effect.mapError(() => refuse(`${requested} cannot be read`)))
    if (info.type !== 'Directory') return yield* refuse(`${requested} is a ${info.type}, not a directory`)
    return resolved
  })

export interface SharedServerRouterOptions {
  readonly runtimes: ProjectRuntimesShape
}

export type SharedServerApp = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unknown,
  HttpServerRequest.HttpServerRequest | Scope.Scope | ProjectRuntimeServices
>

/**
 * The daemon's single HTTP app: reads `?project=`, acquires that project's runtime (booting it on first use) and
 * delegates every request — WebSocket upgrade and `POST /invoke/<id>` — to that project's cached transport app. The
 * project stays acquired until the request ends, which for a WebSocket is when its connection closes, so the daemon can
 * tell an attached terminal from an idle project.
 */
export const makeSharedServerRouter = (options: SharedServerRouterOptions): SharedServerApp =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const requested = projectOf(request.url)
    if (requested === undefined) return missingProject
    const resolved = yield* Effect.exit(canonicalProject(requested))
    if (Exit.isFailure(resolved)) return refusal(resolved.cause)
    const acquired = yield* Effect.exit(options.runtimes.acquire(resolved.value))
    if (Exit.isFailure(acquired)) return refusal(acquired.cause)
    const handle = acquired.value
    return yield* handle.app.pipe(Effect.ensuring(options.runtimes.release(handle)))
  })
