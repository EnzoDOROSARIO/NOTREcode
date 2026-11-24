# @maocode/host

The host process, for what Effect has no service for. Command-line arguments and terminal checks come from `Stdio`, single environment variables from `Config`, spawning from `effect/process`, and `NodeRuntime.runMain` covers signals and exit codes for a plain entry point. `Host` covers the rest:

| Member                                  | What                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `env`                                   | A snapshot of every environment variable, for a child that inherits the whole environment.        |
| `pid`, `execPath`, `script`, `platform` | This process, its executable (to start a child on the same runtime), its entry script and its OS. |
| `memory`                                | This process's `rss`, `heapUsed` and `external` bytes (a benchmark's memory reading).             |
| `isAlive(pid)`                          | `kill(pid, 0)`: the pid exists and this user may signal it.                                       |
| `isGroupAlive(pid)`                     | The same for the process group `pid` leads.                                                       |
| `signalGroup({ pid, signal })`          | Signals a detached child's whole group; fails `HostSignalFailed`.                                 |
| `onSignal(signal)`                      | A `Stream` of received signals; the handler lives as long as the stream runs.                     |
| `setExitCode(code)`                     | The exit code once the work drains, without cutting pending output short.                         |

`Host` is a `Context.Reference` whose default is the Node adapter (`src/node.ts`), so plugin setup needs no extra service. Provide another with `Layer.succeed(Host, …)` in a test or on another runtime; `layerNode` provides the Node one explicitly. `silenceWarnings(matches)` drops matching process warnings at a CLI entry point.

`src/node.ts` is the only maocode source file that reads `globalThis.process`; `packages/transport/test/no-node-imports.test.ts` enforces it.
