import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Effect, Schema } from 'effect'

/** A URL path segment: lower-case words joined by dashes (`camera`). */
const Segment = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/u))

/** An input field name the route fills (`cameraId`, `token`). */
const Field = Schema.String.check(Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/u))

/**
 * A byte stream a plugin serves over HTTP on the web app's own origin, declared as data next to its operations: what a
 * `<video src>`, an `<img src>` or a download link opens. `GET /plugins/<plugin>/<path>/<rest>?<query>` calls the
 * `stream` operation named here with `{ [param]: <rest>, …the query fields listed }`, decoded by that operation's own input
 * Schema, and answers its bytes until the viewer goes away (which interrupts the stream).
 *
 * The request carries no session: whoever holds the URL reaches the operation, which runs as a service participant. The
 * operation is the gate, so it takes a credential in its input (a short-lived token another, authenticated operation
 * handed out, as `cameras.stream` does) and refuses without it. A declaration says so with `authorization: 'plugin-link'`;
 * without it the route refuses before the operation runs.
 *
 * The body is served on the app's own origin, so only passive media types are answered (`passiveContentType`): a page,
 * a script or an SVG would run with the app's session.
 */
export const HttpStream = Schema.Struct({
  plugin: Schema.NonEmptyString,
  /** The segment after the plugin: `live` serves `/plugins/cameras/live/…`. */
  path: Segment,
  /** The `stream` operation whose elements are the body (`Uint8Array` chunks or text). */
  operation: Schema.NonEmptyString,
  description: Schema.String,
  /** The operation checks the credential the URL carries: the one way a stream is published without a session. */
  authorization: Schema.optionalKey(Schema.Literal('plugin-link')),
  /** The input field that takes the rest of the path (`cameraId`); without one the path ends at `path`. */
  param: Schema.optionalKey(Field),
  /** The query parameters passed on as input fields of the same name (`token`); any other is ignored. */
  query: Schema.optionalKey(Schema.Array(Field)),
  /** The response's content type: `default`, or the one `values` names for the query parameter `by` (`format=mjpeg`). */
  contentType: Schema.Struct({
    default: Schema.NonEmptyString,
    by: Schema.optionalKey(Field),
    values: Schema.optionalKey(Schema.Record(Schema.String, Schema.NonEmptyString)),
  }),
  /**
   * The HTTP status of a refusal before the first byte, by the error's tag (`CameraRefused`) or tag and reason
   * (`CameraRefused.check-failed`); any other refusal answers 502, an input the operation's Schema refuses 400.
   */
  statuses: Schema.optionalKey(Schema.Record(Schema.String, Schema.Int.check(Schema.isBetween({ minimum: 400, maximum: 599 })))),
})
export type HttpStream = typeof HttpStream.Type

const passiveTypes = new Set(['application/octet-stream', 'text/plain', 'text/csv', 'application/json', 'multipart/x-mixed-replace'])
const passiveFamilies = ['audio/', 'video/']
const passiveImages = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'])

/** A media type a browser shows or downloads without running it: audio, video, raster images, text, bytes, MJPEG. */
export const passiveContentType = (contentType: string) => {
  const essence = (contentType.split(';')[0] ?? '').trim().toLowerCase()
  return passiveTypes.has(essence) || passiveImages.has(essence) || passiveFamilies.some(family => essence.startsWith(family))
}

/** The route prefix every declared stream lives under: `/plugins/<plugin>/<path>/`. */
export const httpStreamPrefix = '/plugins/'

export const httpStreams = defineOperation({
  id: 'http.streams',
  kind: 'query',
  description:
    "The byte streams plugins serve over HTTP on the web app's origin (`GET /plugins/<plugin>/<path>/…`): each with the stream operation it reads, the input fields the URL fills and its content type. Plugins add them with `contributeHttpStream`. Read-only.",
  input: Schema.Struct({}),
  output: Schema.Array(HttpStream),
})

/** No plugin serves a stream: the base every `contributeHttpStream` adds to. */
export const httpStreamsBase = contribute(httpStreams).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })

/** Adds a plugin's HTTP byte streams to `http.streams`; the route finds them in the generation serving the request. */
export const contributeHttpStream = (options: { readonly plugin: string; readonly entries: ReadonlyArray<HttpStream> }) =>
  whenLoaded(
    contribute(httpStreams).finalize({
      name: `http-${options.plugin}`,
      map: entries => Effect.succeed([...entries, ...options.entries]),
    }),
  )
