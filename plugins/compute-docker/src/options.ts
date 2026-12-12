import { Schema } from 'effect'

export const DockerComputeOptions = Schema.Struct({
  /** Absolute path of the docker CLI (`/usr/local/bin/docker`). A bare name is refused: PATH lookups are not trusted here. */
  dockerPath: Schema.optionalKey(Schema.String),
  /** The image a machine runs when its spec names none. It must contain the worker (`notre`, or node plus the fleet package). */
  image: Schema.optionalKey(Schema.String),
  /**
   * The container's command, as words; `{url}` becomes the coordinator URL. Default `["notre", "worker", "join", "{url}"]`;
   * the adapter appends `--id`, `--home`, `--slots`, `--tools`, `--labels`.
   */
  command: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  /** Extra `docker run` arguments placed before the image (`-v`, `--network`, `--platform`). */
  runArgs: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * The host name containers reach this machine by. A loopback coordinator URL (127.0.0.1, localhost) is rewritten to
   * it and `--add-host <it>:host-gateway` is added. Default `host.docker.internal`; null keeps the URL as it is.
   */
  hostAlias: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Micro-dollars per hour a container is billed at. Default 0. */
  costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Tools the worker advertises. Default `node`. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The worker's directory inside the container. Default `/tmp/notrecode-worker`. */
  workerHome: Schema.optionalKey(Schema.String),
})
export type DockerComputeOptions = typeof DockerComputeOptions.Type
