import { Schema } from 'effect'

export const DockerComputeOptions = Schema.Struct({
  /** Absolute path of the docker CLI (`/usr/local/bin/docker`). A bare name is refused: PATH lookups are not trusted here. */
  dockerPath: Schema.optionalKey(Schema.String).annotate({
    description: 'Absolute path of the docker CLI (`/usr/local/bin/docker`). A bare name is refused: PATH lookups are not trusted here.',
  }),
  /** The image a machine runs when its spec names none. It must contain the worker (`notre`, or node plus the fleet package). */
  image: Schema.optionalKey(Schema.String).annotate({
    description: 'The image a container machine runs when its spec names none; it must contain the worker (`notre`).',
  }),
  /**
   * The container's command, as words; `{url}` becomes the coordinator URL. Default `["notre", "worker", "join", "{url}"]`;
   * the adapter appends `--id`, `--home`, `--slots`, `--tools`, `--labels`.
   */
  command: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)).annotate({
    description: 'The container command as words; `{url}` becomes the coordinator URL. Default `notre worker join {url}`.',
  }),
  /** Extra `docker run` arguments placed before the image (`-v`, `--network`, `--platform`). */
  runArgs: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'Extra `docker run` arguments placed before the image (`-v`, `--network`, `--platform`).',
  }),
  /**
   * The host name containers reach this machine by. A loopback coordinator URL (127.0.0.1, localhost) is rewritten to
   * it and `--add-host <it>:host-gateway` is added. Default `host.docker.internal`; null keeps the URL as it is.
   */
  hostAlias: Schema.optionalKey(Schema.NullOr(Schema.String)).annotate({
    description:
      'The host name containers reach this machine by; a loopback coordinator URL is rewritten to it. Default `host.docker.internal`; null keeps the URL.',
  }),
  /** Micro-dollars per hour a container is billed at. Default 0. */
  costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: 'What a container is billed at for budgets, in micro-dollars per hour. Default 0.',
  }),
  /** Tools the worker advertises. Default `node`. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)).annotate({ description: 'Tools the worker in a container advertises. Default `node`.' }),
  /** The worker's directory inside the container. Default `/tmp/notrecode-worker`. */
  workerHome: Schema.optionalKey(Schema.String).annotate({ description: "The worker's directory inside the container. Default `/tmp/notrecode-worker`." }),
})
export type DockerComputeOptions = typeof DockerComputeOptions.Type
