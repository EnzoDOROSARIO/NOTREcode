import { Effect, FileSystem, Path, type Schema } from 'effect'

/**
 * A fake user home with invented Claude Code, Codex, opencode and pi settings. `secret-value-123` stands in for every
 * credential: tests assert it never reaches a preview, an item or a log, and that only `secret:ALIAS` references do.
 */
export const fixtureSecret = 'secret-value-123'

interface SettingsFixtureHome {
  readonly home: string
  readonly project: string
  readonly paths: {
    readonly claudeJson: string
    readonly claudeSettings: string
    readonly projectMcp: string
    readonly projectClaudeSettings: string
    readonly codexConfig: string
    readonly opencodeJson: string
    readonly piSettings: string
  }
}

const write = (file: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, content)
  })

const json = (value: Schema.Json) => `${JSON.stringify(value, null, 2)}\n`

/**
 * Every harness's files under one fake home (and a project directory for the per-project settings). `platform` picks the
 * config layout OpenCode's files go under, so a test can lay out the macOS one the way that system does.
 */
export const writeSettingsHome = (input: { readonly home: string; readonly project: string; readonly platform?: string | undefined }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    // An explicit harness home has no XDG variables behind it, so the platform alone decides the config directory.
    const configDirectory =
      input.platform === 'darwin'
        ? path.join(input.home, 'Library', 'Application Support')
        : input.platform === 'win32'
          ? path.join(input.home, 'AppData', 'Roaming')
          : path.join(input.home, '.config')
    const paths = {
      claudeJson: path.join(input.home, '.claude.json'),
      claudeSettings: path.join(input.home, '.claude', 'settings.json'),
      projectMcp: path.join(input.project, '.mcp.json'),
      projectClaudeSettings: path.join(input.project, '.claude', 'settings.json'),
      codexConfig: path.join(input.home, '.codex', 'config.toml'),
      opencodeJson: path.join(configDirectory, 'opencode', 'opencode.jsonc'),
      piSettings: path.join(input.home, '.pi', 'agent', 'settings.json'),
    }
    const files: ReadonlyArray<readonly [string, string]> = [
      [
        paths.claudeJson,
        json({
          mcpServers: {
            github: {
              type: 'stdio',
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: { GITHUB_TOKEN: fixtureSecret },
            },
          },
          projects: {
            [input.project]: {
              mcpServers: { staging: { type: 'sse', url: 'https://mcp.staging.example.test/sse', headers: { Authorization: `Bearer ${fixtureSecret}` } } },
            },
          },
        }),
      ],
      [
        paths.claudeSettings,
        json({
          permissions: {
            defaultMode: 'acceptEdits',
            deny: ['Bash(git push:*)', 'Read(secrets/**)', 'Edit(**/*.test.ts)', 'WebFetch(domain:evil.example)', 'mcp__search__query', 'NotARule(x)'],
            allow: ['Bash(npm test)'],
            ask: ['Edit(**)'],
          },
          model: 'claude-sonnet-4-5',
        }),
      ],
      [paths.projectMcp, json({ mcpServers: { local: { command: 'node', args: ['server.js'], env: { API_KEY: fixtureSecret } } } })],
      [paths.projectClaudeSettings, json({ permissions: { deny: ['Write(docs/**)'] } })],
      [
        paths.codexConfig,
        [
          'model = "gpt-5-codex"',
          'approval_policy = "on-request"',
          'sandbox_mode = "workspace-write"',
          '',
          '[mcp_servers.codexhub]',
          'command = "codex-mcp"',
          'args = ["--stdio"]',
          `env = { CODEX_TOKEN = "${fixtureSecret}" }`,
          '',
          '[mcp_servers.remote]',
          'url = "https://mcp.remote.example.test/mcp"',
          `http_headers = { "X-Api-Key" = "${fixtureSecret}" }`,
          'bearer_token_env_var = "REMOTE_TOKEN"',
          '',
          '[mcp_servers.searchy]',
          `url = "https://mcp.example.test/sse?token=${fixtureSecret}"`,
          '',
        ].join('\n'),
      ],
      [
        paths.opencodeJson,
        [
          '{',
          '  // a local server, and a URL a comment-stripping regex would eat',
          '  "mcp": {',
          `    "local": { "type": "local", "command": ["uvx", "local-mcp"], "environment": { "LOCAL_TOKEN": "${fixtureSecret}" } },`,
          `    "remote": { "type": "remote", "url": "https://mcp.opencode.example.test/mcp", "headers": { "Authorization": "${fixtureSecret}" } },`,
          '  },',
          '  "permission": { "edit": "allow", "bash": { "git push": "deny" }, "webfetch": "deny" },',
          '  "model": "opencode/gpt-5",',
          '}',
          '',
        ].join('\n'),
      ],
      [paths.piSettings, json({ defaultProvider: 'anthropic', defaultModel: 'claude-sonnet-4-5' })],
    ]
    yield* Effect.forEach(files, entry => write(entry[0], entry[1]), { discard: true })

    return { home: input.home, project: input.project, paths } satisfies SettingsFixtureHome
  })

/** A home whose Claude Code settings file is truncated JSON that still contains a credential: the report names the shape, never the text. */
export const writeBrokenClaudeJson = (input: { readonly home: string }) =>
  write(`${input.home}/.claude.json`, `{"mcpServers": {"github": {"type": "stdio", "command": "npx", "env": {"GITHUB_TOKEN": "${fixtureSecret}"}}}`)
