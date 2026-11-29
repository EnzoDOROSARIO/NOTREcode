/**
 * The output policy behind `cli-output-inventory.test.ts`: one row per `mao` verb the CLI generates from an exposed
 * operation that prints the operation's own JSON, saying whether that JSON is the answer a person wants (a stored
 * document, a patch, a protocol frame, a machine catalog) or a report that is still missing.
 *
 * The rows are keyed by operation id, never by command path: a verb's path, its category and its flags are derived from
 * the manifest the test boots, so a renamed or re-spelled verb needs no edit here and a new one fails the gate instead of
 * quietly printing JSON.
 *
 * Two ledgers, and the difference is what a landing has to do:
 *
 * - `rawByDesign` — the JSON *is* the deliverable (`threads.export` is the document `threads import` reads,
 *   `mao code apply-action` answers a patch, `drafts.cursor` is a CRDT frame). A formatter here would drop what the caller needs.
 * - `pendingReports` — a first-party verb a person reads whose human screen is not written yet: the row says what the
 *   screen should show, `pendingCeiling` says how many may remain, and that number only goes down (AGENTS.md: fix the
 *   finding the gate lists; never raise the bound).
 */

/** What a verb answers, derived from the operation: the closed set the inventory labels every row with. */
export type OutputCategory = 'list' | 'show' | 'read' | 'write'

/** The render tags an exposure can declare (`@maocode/mcp/render`); `undefined` means the command prints its JSON. */
type RenderTag = 'Text' | 'Table' | 'Formatter'

/** One generated verb, as the booted manifest and the command plan spell it. */
export interface VerbRow {
  readonly path: string
  readonly operation: string
  readonly category: OutputCategory
  readonly render: RenderTag | undefined
}

/** Verb words that answer a list, and ones that answer one thing: everything else reads as a plain `read`. */
const listed = new Set([
  'actions',
  'blocks',
  'candidates',
  'categories',
  'children',
  'clients',
  'contracts',
  'contributions',
  'grants',
  'history',
  'importable',
  'invitations',
  'kinds',
  'list',
  'options',
  'patterns',
  'peers',
  'presets',
  'proposals',
  'receipts',
  'recent',
  'search',
  'sessions',
  'signals',
  'sources',
  'symbols',
  'timeline',
  'tools',
  'versions',
])
const shown = new Set([
  'audit',
  'backends',
  'changes',
  'config',
  'counts',
  'describe',
  'detect',
  'diff',
  'explain',
  'export',
  'featuremap',
  'get',
  'get-mode',
  'info',
  'isolation',
  'limits',
  'location',
  'me',
  'mode',
  'preferences',
  'quota',
  'refresh',
  'resolve',
  'route',
  'show',
  'status',
])

/** `compositions.get` reads as a `show`, `compositions.list` as a `list`, and any mutation as a `write`. */
export const categoryOf = (operation: string, kind: 'mutation' | 'query'): OutputCategory => {
  if (kind === 'mutation') return 'write'
  const word = (operation.split('.').at(-1) ?? '').toLowerCase()
  if (listed.has(word)) return 'list'
  if (shown.has(word)) return 'show'
  return 'read'
}

/** Why a verb prints the operation's own JSON instead of a report: the shape that makes a formatter the wrong tool. */
type RawShape = 'catalog' | 'document' | 'machine' | 'patch' | 'protocol'

export interface RawByDesign {
  readonly raw: RawShape
  /** What the JSON is, and who reads it instead of a person: one bounded sentence (the test refuses a stub). */
  readonly why: string
}

/**
 * Verbs whose JSON answer is the deliverable. Each row names the shape and its consumer, because "it is raw" is not a
 * reason a reader can check.
 */
const designRows = {
  'code.actions': {
    raw: 'catalog',
    why: 'The language server code actions, each with the payload `mao code apply-action` replays: the ids and the edits are the answer.',
  },
  'code.applyAction': { raw: 'patch', why: 'It answers the edit that landed, as the language server composed it; `code.diagnostics` reports the result.' },
  'code.rename': { raw: 'patch', why: 'A workspace rename answers the file edits it applied, which is what a caller reads back or replays.' },
  'code.renamePreview': { raw: 'patch', why: 'A preview of a workspace rename is that same edit set, computed and not applied: a table would drop the edits.' },
  'code.symbols': { raw: 'catalog', why: 'Workspace symbols are positions a client or `code rename` acts on; the location of each symbol is the value.' },
  'compositions.get': {
    raw: 'document',
    why: 'One stored composition version is the document itself (blocks, phases, options): `compositions.diff` compares two.',
  },
  'config.location': { raw: 'document', why: 'Where a scope is stored plus its raw document, which is what a person edits and a diff check compares.' },
  'config.resolve': {
    raw: 'machine',
    why: 'One setting as the running runtime applies it: any JSON value, printed unchanged so a script reads what a plugin sees.',
  },
  'docklayout.get': {
    raw: 'document',
    why: 'This device’s saved panel layout tree, which the web client loads back whole; tabs and floating groups are the value.',
  },
  'docklayout.presets.get': { raw: 'document', why: 'One saved layout preset, migrated to the current version: the tree is what the client applies.' },
  'docklayout.set': {
    raw: 'document',
    why: 'It answers the layout it stored, validated and migrated, so the client can show exactly what it will load next time.',
  },
  'drafts.create': { raw: 'document', why: 'A shared draft’s starting state is a Yjs document, handed to the client that joins the room.' },
  'drafts.cursor': { raw: 'protocol', why: 'A cursor announcement carries Yjs relative positions, a frame between editing clients and never a human report.' },
  'drafts.update': { raw: 'protocol', why: 'One CRDT update is an opaque base64 frame another editing client applies; nothing about it reads as text.' },
  'events.publish': { raw: 'protocol', why: 'It answers the retained event (id, seq, payload) that `events.watch` subscribers receive, in the same shape.' },
  'events.recent': {
    raw: 'protocol',
    why: 'Retained events keep their raw payload for the automations that replay them, so the record is the answer and `--json` is its reader.',
  },
  'mcp.servers.config': {
    raw: 'document',
    why: 'The stored MCP server configuration (transport, command or URL, arguments, environment): what a person reviews or hands over.',
  },
  'operations.contracts': {
    raw: 'catalog',
    why: 'The JSON Schema of every operation in this generation, the cross-language contract agents and SDKs compile against.',
  },
  'operations.explain': { raw: 'catalog', why: 'An operation’s winning implementation and the contributions around it, as the plan a plugin author diffs.' },
  'operations.options': {
    raw: 'catalog',
    why: 'The options the active composition sets for one operation, each with the layer that set it: read by plugins, not people.',
  },
  'threads.export': {
    raw: 'document',
    why: 'The versioned JSON document `mao threads import` accepts; a table would break the round trip the command exists for.',
  },
  'tools.call': { raw: 'protocol', why: 'It runs one exposed tool and answers that tool’s own output, whatever shape it is: the pass-through is the point.' },
  'tools.describe': { raw: 'catalog', why: 'Full descriptions and input JSON Schemas of exposed tools, which an agent compiles a call from.' },
  'tools.search': { raw: 'catalog', why: 'A ranked tool index for an agent to pick an id from; the scores and ids are what `tools describe` takes next.' },
  'ui.contributions': {
    raw: 'catalog',
    why: 'The panel kinds and slot items UI plugins contribute, the manifest the web client and `mao ui` panels mount from.',
  },
  'watchtower.featuremap': {
    raw: 'document',
    why: 'The feature × project matrix with its evidence cells is a large machine-only table that the docs site renders, not a terminal list.',
  },
  'workspaces.diff': {
    raw: 'patch',
    why: 'The diff a thread workspace changed against its base, `--git` patch included: a review reads the patch, not a summary of it.',
  },
} satisfies Readonly<Record<string, RawByDesign>>

/** Looked up by operation id (never by path), so a renamed verb needs no edit and a new verb has no row at all. */
export const rawByDesign: ReadonlyMap<string, RawByDesign> = new Map(Object.entries(designRows))

export interface PendingReport {
  /** What the human screen should show, in one bounded sentence (the test refuses a stub). */
  readonly shows: string
}

/**
 * First-party verbs a person reads whose human screen is not written yet, and what that screen says. Every row here is a
 * gap the CLI-output plan ranks; landing one moves the row into `rawByDesign` (if the JSON was right after all) or
 * deletes it, and lowers `pendingCeiling` in the same change.
 */
const pendingRows = {
  'accounts.add': { shows: 'the account added, its kind, and where its isolated profile directory lives' },
  'accounts.adopt': { shows: 'one row per detected CLI login adopted, naming the account it became' },
  'accounts.declare': { shows: 'one row per declared account: created, adopted an existing login, or refused and why' },
  'accounts.detect': { shows: 'one row per official CLI login found on this machine, and whether an account already uses it' },
  'accounts.disable': { shows: 'the account, and the routing that will no longer use it until `mao accounts enable`' },
  'accounts.enable': { shows: 'the account back in routing, and the next step if it still needs a sign-in' },
  'accounts.login': { shows: 'whether the provider CLI signed in, and the profile directory it signed in to' },
  'accounts.quota': { shows: 'one row per account: its usage windows, when each was read, and the one nearest its limit' },
  'accounts.refresh': { shows: 'which accounts were re-read, and which provider CLI answered or failed and why' },
  'accounts.remove': { shows: 'the account forgotten, and whether its profile directory went with it' },
  'accounts.status': { shows: 'one line per account: signed in or not, through which provider CLI, and the fix when not' },
  'agent.children': { shows: 'one row per subagent: its run state, whether it reported back, and the thread it runs as' },
  'agent.delegate': { shows: 'one row per child thread started: its task, the thread it runs as, and how to follow it' },
  'agent.interrupt': { shows: 'which turn stopped, in what state it left the thread, and whether a tool was allowed to finish' },
  'agent.steer': { shows: 'the turn the message joined, and whether it is read now or at that turn’s next step' },
  'agent.tools': { shows: 'the tools an agent loads eagerly, then the deferred catalog with its size and token cost' },
  'approvals.getMode': { shows: 'one line: the approval mode in force for this thread or project, and the layer that set it' },
  'approvals.setMode': { shows: 'one line: the approval mode now in force, and for what scope it applies' },
  'checkpoints.create': { shows: 'the checkpoint id, the message seq it recorded, and the workspace it belongs to' },
  'compositions.blocks': { shows: 'one row per building block plugins offer: what it does and the phases it covers' },
  'compositions.reject': { shows: 'the proposal rejected, its id, and that nothing changed because of it' },
  'context.compact': { shows: 'what was pruned and what was summarized, with the tokens the thread’s prompt lost' },
  'docklayout.presets.remove': { shows: 'the preset name that is gone, and how to save one again' },
  'docklayout.presets.save': { shows: 'the preset name it stored, and whether it replaced an earlier preset of that name' },
  'docklayout.reset': { shows: 'that this device falls back to the default arrangement, and how to load a saved preset instead' },
  'harness.grant': { shows: 'the grant, the machine it allows, and what that machine may ask this installation to do' },
  'harness.grantRevoke': { shows: 'the grant revoked, and that a queued or in-flight remote update is now refused' },
  'harness.peerEnroll': { shows: 'the machine now enrolled, and that `mao harness plan fleet` lists it with the next step' },
  'harness.peerRemove': { shows: 'the machine no longer coordinated here, and how to re-enroll it' },
  'improve.apply': { shows: 'the proposal applied, the files it changed, and how to undo it' },
  'improve.dismiss': { shows: 'the proposal dismissed, and that its key returns only with new evidence' },
  'improve.record': { shows: 'the friction event recorded, its id, and that `mao improve review` ranks it' },
  'inbox.archive': { shows: 'how many items left the inbox, and the count still needing the caller' },
  'inbox.counts': { shows: 'the badge counts as a sentence: unread, needing the caller, and mentions' },
  'inbox.get': { shows: 'one item as a report: its kind, what it is about, when it arrived, and the one command it takes' },
  'inbox.list': { shows: 'one row per item, needing-the-caller items first, with the command that answers each' },
  'inbox.markSeen': { shows: 'how many items were marked seen, and the count that still needs the caller' },
  'inbox.markUnread': { shows: 'how many items went back to unread, and the resulting badge count' },
  'inbox.snooze': { shows: 'how many items are snoozed or woken, and when each comes back' },
  'inbox.unarchive': { shows: 'how many items returned to the inbox, and the count needing the caller' },
  'instructions.list': { shows: 'one row per instruction file considered for the directory: path, loaded or not, and why' },
  'instructions.resolve': { shows: 'the instruction files that apply, in load order, with the directory each governs' },
  'mcp.servers.add': { shows: 'the server registered, the tools it now contributes, and where they are listed' },
  'memory.forget': { shows: 'the note deleted, its id, and that nothing else in its scope changed' },
  'memory.list': { shows: 'one row per stored note: its id, scope, kind and first line, newest first' },
  'models.catalog.refresh': { shows: 'how many catalog entries were re-read, and when the snapshot was last taken' },
  'models.limits': { shows: 'one line: the context window and maximum output of the model, and where that number came from' },
  'models.recommend': { shows: 'the recommended model with why it is the cheapest usable one, and the account it runs on' },
  'notifications.mute': { shows: 'what is muted, for which kind or subject, and how to unmute it' },
  'notifications.preferences': { shows: 'one row per rule: kind, channel, device and decision, then the quiet-hours window' },
  'notifications.route': { shows: 'the channels and sound one category uses for that kind and source, in delivery order' },
  'notifications.send': { shows: 'the notification recorded, who it reached, and every channel that delivered or refused it' },
  'notifications.setPreference': { shows: 'the rule as now stored: kind, channel, device and the decision it makes' },
  'notifications.setQuietHours': { shows: 'the quiet-hours window now in force, in its zone, or that it was cleared' },
  'notifications.unmute': { shows: 'what is no longer muted, and that interruptions resume for it' },
  'onboarding.skip': { shows: 'the setup step skipped or offered again, and the one command that continues onboarding' },
  'plugins.allowNetwork': { shows: 'the plugin whose network sandbox is lifted, and what it may reach from now on' },
  'plugins.isolation': { shows: 'one line: whether this machine can isolate plugins, and the check that would make it so' },
  'presets.apply': { shows: 'what the preset applied: the plugins switched, the config set, and what was skipped' },
  'presets.install': { shows: 'the pack installed and the plugins and content it locked, item by item' },
  'presets.installPreview': { shows: 'one row per plugin installing the preset would add, with the content it locks' },
  'presets.list': { shows: 'one row per named preset: its one-sentence purpose, and the built-in packs it applies' },
  'presets.preview': { shows: 'one row per item the preset would add, change, leave as is or skip, with the reason it skips' },
  'processes.shutdown': { shows: 'how many processes stopped, and that the supervisor answered once it was gone' },
  'reviews.changes': { shows: 'one row per file the run changed against its base, with the diff on request' },
  'reviews.mode': { shows: 'one line: the review mode a run that just stopped gets, and the layer that decided it' },
  'reviews.submit': { shows: 'the verdict recorded, the review it closes, and what the reviewer’s comments will change' },
  'runs.get': { shows: 'one run as a report: state, pending approval, input, output, pin, and the activities it committed' },
  'runs.signal': { shows: 'how many parked runs received the event, and which ones are still waiting' },
  'runs.start': { shows: 'the run id it started, its kind, and its state once the drive returns' },
  'secrets.backends': { shows: 'one row per backend: whether it is ready here, where it keeps values, and what to do when it is not' },
  'sessions.importRecent': { shows: 'one row per imported session: the thread it became, and how many files were read' },
  'skills.add': { shows: 'the skill installed, the folder it lives in, and the command that lists it next' },
  'skills.import': { shows: 'one row per skill copied or linked, with the harness it came from' },
  'skills.importable': { shows: 'one row per skill another harness keeps: name, description, folder, and whether it is imported' },
  'skills.remove': { shows: 'the skill folder deleted, and that project skills stay where they are' },
  'triggers.create': { shows: 'the trigger id, the source it listens on, and that the source restarted with it' },
  'triggers.get': { shows: 'one trigger as a report: its condition, fire count, and when it last fired' },
  'triggers.update': { shows: 'the fields that changed, the trigger id, and that its source restarted with them' },
  'trust.grant': { shows: 'the project directory trusted, the fingerprint it is pinned to, and what now loads' },
  'watchtower.sources': { shows: 'one row per watched project: its name, where its checkout is, and when it was last scanned' },
  'web.revoke': { shows: 'the browser session ended, and how to mint the next pairing code' },
} satisfies Readonly<Record<string, PendingReport>>

/** The gaps themselves, by operation id; `coverageOf` is the only reader that decides what a row means. */
export const pendingReports: ReadonlyMap<string, PendingReport> = new Map(Object.entries(pendingRows))

/**
 * How many verbs may sit on the pending ledger: the count it holds today, and a bound that only shrinks. Landing one
 * report deletes its row and lowers this number in the same change; a new verb that needs one pushes the ledger over and
 * fails, so the gap cannot grow by adding a command that prints JSON.
 */
export const pendingCeiling = 82

/** One hand-written command that prints JSON on purpose, with the recording that proves what it prints. */
export interface HandWrittenRaw {
  readonly raw: RawShape
  readonly why: string
  /** A recording under `apps/cli/artifacts/` the test checks exists: the evidence, not a second copy of the output. */
  readonly evidence: string
}

/**
 * Hand-written commands whose stdout is a payload or a stream, keyed by command path. `ops run` is the escape hatch that
 * prints whatever operation the caller names, and `ops watch` prints one JSON object per event: both are contracts other
 * programs read, so neither gets a human renderer.
 */
const handWrittenRows = {
  'ops run': {
    raw: 'protocol',
    why: 'It prints the named operation’s own output, whichever operation that is: the caller asked for the data, not a report.',
    evidence: 'artifacts/render-parity/b6a-ops-run.txt',
  },
  'ops watch': {
    raw: 'protocol',
    why: 'One JSON object per streamed event, in order, for the program that asked: a report would drop the sequence.',
    evidence: 'artifacts/render-parity/b6b-ops-watch.txt',
  },
} satisfies Readonly<Record<string, HandWrittenRaw>>

/** Keyed by command path, the one place a path is the identity: an `ops` verb has no operation of its own to name. */
export const handWrittenRaw: ReadonlyMap<string, HandWrittenRaw> = new Map(Object.entries(handWrittenRows))

/** What the gate found: which verbs are covered, by what, and which ones still print JSON with no declared decision. */
export interface VerbCoverage {
  /** A formatter owns the human screen: the exposure declares a `render` spec, or a hand-written command draws it. */
  readonly owned: ReadonlyArray<VerbRow>
  /** The JSON is the deliverable, and the row says why. */
  readonly raw: ReadonlyArray<VerbRow>
  /** A first-party report still missing, declared against the ceiling. */
  readonly pending: ReadonlyArray<VerbRow>
  /** Nothing decides what a person sees. */
  readonly uncovered: ReadonlyArray<VerbRow>
}

/** Joins generated verbs against both ledgers; the whole gate is this function plus the assertions around it. */
export const coverageOf = (rows: ReadonlyArray<VerbRow>): VerbCoverage => {
  const owned: Array<VerbRow> = []
  const raw: Array<VerbRow> = []
  const pending: Array<VerbRow> = []
  const uncovered: Array<VerbRow> = []
  for (const row of rows) {
    if (row.render !== undefined) owned.push(row)
    else if (rawByDesign.has(row.operation)) raw.push(row)
    else if (pendingReports.has(row.operation)) pending.push(row)
    else uncovered.push(row)
  }
  return { owned, raw, pending, uncovered }
}

/** Every operation a ledger names, so the test can refuse a row about a verb that no longer exists. */
export const declaredOperations: ReadonlyArray<string> = [...rawByDesign.keys(), ...pendingReports.keys()]
