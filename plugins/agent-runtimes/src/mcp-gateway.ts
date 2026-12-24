import type { McpGatewayServer } from '@notrecode/agent-runtime-contracts/protocol'
import { Host, type HostShape } from '@notrecode/host'
import { Context, Effect, type FileSystem, Option, Schema } from 'effect'

/**
 * The MCP server each local CLI turn is handed (t3code's MCP gateway): absent by default, so a runtime nobody configured
 * passes its CLI nothing; the built-in registry provides it from the installation home.
 */
export const McpGateway = Context.Reference<McpGatewayServer | undefined>('@notrecode/agent-runtimes/McpGateway', { defaultValue: () => undefined })

/**
 * Where a plain chat's CLI runs (a thread started with no folder, `threads.create { folder: "none" }`): one private,
 * empty directory per thread under this root, so the CLI and its own tools never work in the server's own folder, and a
 * resumed session finds the same directory. Unset (a test, a distribution that wires no home), such a turn is refused
 * as before, with the way to pick a folder. Like the gateway, the built-in registry provides it from the installation home.
 */
export const PlainChatRoot = Context.Reference<string | undefined>('@notrecode/agent-runtimes/PlainChatRoot', { defaultValue: () => undefined })

/**
 * The tools a CLI turn sees listed; every other exposed tool stays one `tools.search` away. Claude Code puts each listed
 * name in its cached prefix: all 783 cost ~11k tokens per request (prompt-cache study 2026-12-18). These are the most
 * called across 16k agent calls (the top 40 carried 73% of them), less the owner-only administration.
 */
const gatewayCore = [
  'agents.send',
  'agents.read',
  'agents.mail',
  'agents.list',
  'agents.ofThread',
  'agent.delegate',
  'agent.steer',
  'agent.interrupt',
  'agent.children',
  'wake.me',
  'messages.list',
  'messages.send',
  'threads.get',
  'threads.search',
  'threads.list',
  'threads.create',
  'runs.list',
  'runs.get',
  'runs.inspect',
  'runs.timeline',
  'traces.list',
  'traces.get',
  'landing.queue',
  'landing.enqueue',
  'landing.history',
  'browser.navigate',
  'browser.snapshot',
  'browser.screenshot',
  'browser.click',
  'browser.status',
  'browser.close',
  'page.tools',
  'page.call',
  'runtime.info',
  'server.clients',
  'accounts.list',
  'config.get',
  'config.search',
  'triggers.create',
  'usage.thread',
]

const gatewayExposed = ['mcp.*']
const gatewayExcluded = ['mcp.servers.*', 'mcp.approvals.*']

/** The header the serve's `/mcp` reads a forwarded caller's claim from (`forwardedCallerHeader` in `@notrecode/mcp`). */
const forwardedCallerHeader = 'x-notrecode-forwarded-caller'

/**
 * Set by a keeper in its CLI's environment: the password of the address it serves for that CLI (`@notrecode/mcp/forward-http`),
 * sent there instead of the server's. An environment is readable by its own user only; arguments are not.
 */
export const mcpPassVariable = 'NOTRECODE_MCP_PASS'

const decodeServed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ url: Schema.String })))

/** One word for `sh`: bare when it is plainly safe, single-quoted otherwise. */
const shellQuote = (word: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)

/**
 * Reads into `u` and `t` the address and the password of the serve that home `$h` records, `t` empty when there is none.
 * Everything a session sends to that address sends this password, which one server process minted and only it takes: a
 * program that got the port, or the process id, of a serve that died is never handed the owner token.
 */
const servedInShell = [
  'j=; t=',
  '{ read -r j < "$h/servers/served.json"; } 2>/dev/null',
  'u=${j#*"\\"url\\":\\""}',
  'u=${u%%"\\""*}',
  'p=${j#*"\\"pid\\":"}',
  'p=${p%%[!0-9]*}',
  'case $j in *"\\"password\\":\\""*) t=${j#*"\\"password\\":\\""}; t=${t%%"\\""*};; esac',
  'kill -0 "$p" 2>/dev/null || t=',
]

/**
 * The launched session's Bash hook as one `/bin/sh`, since a CLI boot per hook event cost ~0.45 s: it posts the
 * running serve's password (`servedInShell`) and the hook's stdin to that serve
 * (`http-mount.ts`), and runs `fallback` (the CLI hook, which boots) only when no serve answers. A `sh` that is bash (macOS,
 * Arch, Fedora) opens the connection itself, because every process it starts is added to each command an agent runs; any
 * other `sh`, or an address that is not plain http, posts with curl: the system's by full path (a wrapped one first on PATH
 * starts slower), without the person's `.curlrc`. An answer cut short counts as none, so a refusal is never read as a pass.
 * A Pre whose claim holds a spawn slot leaves a marker named by its tool call id; a Post without one has nothing to give
 * back and posts nothing.
 * Only an unescaped `"hook_event_name":"Post` counts as a Post: the same text inside a command arrives escaped.
 */
const shellHookScript = (options: { readonly home: string; readonly fallback: ReadonlyArray<string> }) => {
  const mark = '{ mkdir -p "$m" && : > "$m/$id"; find "$m" -type f -mmin +30 -delete; } >/dev/null 2>&1'
  return [
    `h=${shellQuote(options.home)}`,
    'm="$h/servers/shell-hook"',
    // Lengths are counted in bytes, and a serve that hangs up mid-request is a failed request, not the end of the hook.
    'LC_ALL=C; trap "" PIPE',
    // bash and zsh read the input themselves; dash, and Linux when the input is a socket, read nothing here and need `cat`.
    '{ in=$(</dev/stdin); } 2>/dev/null',
    '[ -n "$in" ] || in=$(cat)',
    'post=',
    'case $in in *"\\"hook_event_name\\":\\"Post"*) post=1;; esac',
    'id=${in#*"\\"tool_use_id\\":\\""}',
    '[ "$id" = "$in" ] && id=',
    'id=${id%%"\\""*}',
    'case $id in *[!A-Za-z0-9_-]*) id=;; esac',
    'if [ -n "$post" ] && [ -n "$id" ]; then [ -e "$m/$id" ] || exit 0; rm -f "$m/$id"; fi',
    ...servedInShell,
    'if [ -n "$t" ]; then',
    'a=${u#http://}; code=; body=; up=',
    'case $BASH_VERSION:$u in ?*:http://*[!0-9.a-z:-]*) ;; ?*:http://*:[0-9]*) {',
    'up=1',
    'printf "POST /agent-runtimes/shell-hook HTTP/1.0\\r\\nHost: %s\\r\\nContent-Type: text/plain\\r\\nContent-Length: %s\\r\\n\\r\\n%s\\n%s" "$a" "$((${#t}+${#in}+1))" "$t" "$in" >&3',
    'n=; IFS=" " read -r -t 5 v code v <&3',
    'while IFS= read -r -t 5 v <&3; do v=${v%?}; case $v in "") break;; [Cc]ontent-[Ll]ength:*) n=${v##*[!0-9]};; esac; done',
    'IFS= read -r -t 5 -d "" body <&3',
    '[ "${#body}" = "${n:-0}" ] || code=',
    '} 2>/dev/null 3<>"/dev/tcp/${a%:*}/${a##*:}";; esac',
    'if [ -z "$up" ]; then',
    'c=/usr/bin/curl; [ -x "$c" ] || c=curl',
    'out=$(printf "%s\\n%s" "$t" "$in" | "$c" -q -s --max-time 5 --data-binary @- -w "%{http_code}" "$u/agent-runtimes/shell-hook")',
    'code=${out#"${out%???}"}',
    'body=${out%???}',
    'fi',
    'if [ "$code" = 200 ]; then [ -n "$body" ] && printf "%s\\n" "$body"; exit 0; fi',
    `if [ "$code" = 201 ]; then [ -n "$id" ] && ${mark}; exit 0; fi`,
    'fi',
    `[ -z "$post" ] && [ -n "$id" ] && ${mark}`,
    `printf "%s" "$in" | NOTRECODE_HOME="$h" ${options.fallback.map(shellQuote).join(' ')}`,
  ].join('\n')
}

/** How the gateway a CLI turn is handed is built. */
export class McpGatewayServers {
  /**
   * `notre mcp serve` against `home`, serving what a native agent's default catalog holds: the exposed operations and every
   * configured server's `mcp.<server>.<tool>`, without the server and approval administration. It runs the CLI this
   * process was started as (`host`: the compiled binary, or `node <entry>` from sources or the bundle), never the `notre`
   * first on PATH, which can be another build with other operations.
   */
  static for(options: {
    readonly home: string
    readonly host: Pick<HostShape, 'execPath' | 'script'>
    /** Also hand the CLI's own shell tool the `shell.guard` hook (`McpGatewayServer.shellHook`). */
    readonly shellHook?: boolean
    /** Where a launch trusts that hook on its own (`McpGatewayServer.shellHookTrust`); every Codex home by default. */
    readonly shellHookTrust?: 'allHomes' | 'notrecodeHomes'
    /** Hand a CLI that speaks Streamable HTTP the serve's own `/mcp` (`McpGatewayServer.overHttp`). */
    readonly overHttp?: boolean
  }): McpGatewayServer {
    const serve = [
      'mcp',
      'serve',
      ...gatewayExposed.flatMap(id => ['--expose', id]),
      ...gatewayExcluded.flatMap(id => ['--exclude', id]),
      ...gatewayCore.flatMap(id => ['--core', id]),
    ]
    const entry = options.host.script
    const notre = entry === undefined || !/\.(?:[cm]?[jt]s)$/u.test(entry) ? [options.host.execPath] : [options.host.execPath, entry]
    const server = {
      name: 'notrecode',
      command: options.host.execPath,
      args: [...notre.slice(1), ...serve],
      env: { NOTRECODE_HOME: options.home },
      ...(options.overHttp === true ? { overHttp: true } : {}),
    }
    if (options.shellHook !== true) return server
    // The same line for every turn of this installation: Codex trusts a hook by the hash of its command, so a thread or run
    // id in it would ask for trust again on each turn. The guard is installation-wide and needs neither.
    const script = shellHookScript({ home: options.home, fallback: [...notre, 'agent-runtimes', 'shell-hook'] })
    const hook = { shellHook: `/bin/sh -c ${shellQuote(script)}`, shellHookScript: script }
    return options.shellHookTrust === 'notrecodeHomes' ? { ...server, ...hook, shellHookTrust: options.shellHookTrust } : { ...server, ...hook }
  }

  /** `for` the CLI this process runs as. */
  static of(
    home: string,
    options: { readonly shellHook?: boolean; readonly shellHookTrust?: 'allHomes' | 'notrecodeHomes'; readonly overHttp?: boolean } = {},
  ): Effect.Effect<McpGatewayServer> {
    return Effect.map(Host, host => McpGatewayServers.for({ home, host, ...options }))
  }

  /**
   * The gateway one turn hands its CLI: its calls run in the turn's thread (`notre mcp serve` reads `NOTRE_THREAD_ID`), under
   * that thread's approval mode and settings, and name the run, as a native turn's shell commands do. A turn whose CLI
   * outlives it (a warm session) passes no run: the gateway then stays the same from one turn to the next.
   */
  static forTurn(gateway: McpGatewayServer, turn: { readonly threadId: string; readonly runId?: string }): McpGatewayServer {
    const env = { ...gateway.env, NOTRE_THREAD_ID: turn.threadId }
    return { ...gateway, env: turn.runId === undefined ? env : { ...env, NOTRE_RUN_ID: turn.runId } }
  }

  /**
   * An `overHttp` gateway pointed at the serve `served` (`<home>/servers/served.json`) records, on loopback: the CLI
   * then posts to it itself, with the headers the stdio forwarder would send (`plugins/mcp/src/forward.ts`), instead of
   * spawning `notre mcp serve` per session. What it sends as its token is read when the CLI connects, so it never reaches the
   * CLI's argv: its keeper's password when it has one (`mcpPassVariable`), the serve's when its keeper could not listen.
   * Unchanged (stdio) when the gateway is not `overHttp` or no address can be read.
   */
  static reach(
    gateway: McpGatewayServer,
    turn: { readonly served: string | undefined; readonly project: string; readonly threadId: string },
  ): McpGatewayServer {
    const home = gateway.env.NOTRECODE_HOME
    if (gateway.overHttp !== true || turn.served === undefined || home === undefined) return gateway
    const served = decodeServed(turn.served)
    if (Option.isNone(served)) return gateway
    const url = new URL(served.value.url)
    if (url.hostname === '0.0.0.0' || url.hostname === '[::]') url.hostname = '127.0.0.1'
    const claim = encodeURIComponent(
      JSON.stringify({ scope: { project: turn.project, thread: turn.threadId }, include: gatewayExposed, exclude: gatewayExcluded, core: gatewayCore }),
    )
    const headersHelper = [
      `t=$${mcpPassVariable}`,
      `if [ -z "$t" ]; then h=${shellQuote(home)}`,
      ...servedInShell,
      'fi; [ -n "$t" ] || exit 1',
      `printf '{"authorization":"Bearer %s","${forwardedCallerHeader}":"%s"}\\n' "$t" ${shellQuote(claim)}`,
    ].join('\n')
    return { ...gateway, http: { url: `${url.origin}/mcp`, headersHelper: `/bin/sh -c ${shellQuote(headersHelper)}` } }
  }

  /** `reach` with the serve record this gateway's home holds, read now. */
  static reachFrom(
    fileSystem: FileSystem.FileSystem,
    gateway: McpGatewayServer,
    turn: { readonly project: string; readonly threadId: string },
  ): Effect.Effect<McpGatewayServer> {
    if (gateway.overHttp !== true) return Effect.succeed(gateway)
    return Effect.all({
      served: fileSystem.readFileString(`${gateway.env.NOTRECODE_HOME}/servers/served.json`).pipe(Effect.option),
      project: fileSystem.realPath(turn.project).pipe(Effect.orElseSucceed(() => turn.project)),
    }).pipe(
      Effect.map(read => McpGatewayServers.reach(gateway, { served: Option.getOrUndefined(read.served), project: read.project, threadId: turn.threadId })),
    )
  }
}
