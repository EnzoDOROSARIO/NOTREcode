// The part of a Codex session's rollout notrecode reads (`src/codex-rollout.ts`), as codex-cli 0.179 writes it under
// `$CODEX_HOME/sessions/YYYY/MM/DD`: per turn a `task_started`, the session's running total and a `task_complete` naming
// the turn. A fork gets a file of its own that starts with the parent's turns, so its total starts at the parent's.
// Without `CODEX_HOME` nothing is written: the fakes never touch the person's own home.
const fs = process.getBuiltinModule('fs')
const day = process.env.CODEX_HOME === undefined ? null : `${process.env.CODEX_HOME}/sessions/2026/12/24`
const fileOf = session => `${day}/rollout-2026-12-24T10-00-00-${session}.jsonl`

/** The session's turns so far, oldest first, or null when this home holds no such session. */
export const turnsIn = session => {
  if (day === null || !fs.existsSync(fileOf(session))) return null
  const turns = []
  for (const line of fs.readFileSync(fileOf(session), 'utf8').trimEnd().split('\n')) {
    const { payload } = JSON.parse(line)
    if (payload.type === 'token_count') turns.push({ total: payload.info.total_token_usage })
    if (payload.type === 'task_complete') turns.at(-1).id = payload.turn_id
  }
  return turns
}

const save = (session, turns) => {
  fs.mkdirSync(day, { recursive: true })
  const lines = [
    { type: 'session_meta', payload: { id: session } },
    ...turns.flatMap(turn => [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: turn.id } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: turn.total } } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: turn.id } },
    ]),
  ]
  fs.writeFileSync(fileOf(session), lines.map(line => `${JSON.stringify(line)}\n`).join(''))
}

/** Records one more turn of the session, whose running total grows by `spent`. */
export const recordTurn = (session, id, spent) => {
  if (day === null) return
  const turns = turnsIn(session) ?? []
  const before = turns.at(-1)?.total
  const grown = Object.entries(spent).map(([name, count]) => [name, (before?.[name] ?? 0) + count])
  save(session, [...turns, { id, total: Object.fromEntries(grown) }])
}

/** Starts a session's file over: `codex exec` without `resume` opens a new one, and the fake names them all alike. */
export const forget = session => {
  if (day !== null) fs.rmSync(fileOf(session), { force: true })
}

/** Copies the session up to and including `lastTurn`, or answers the refusal the real server gives. */
export const forkSession = (session, fork, lastTurn) => {
  const turns = turnsIn(session)
  if (turns === null) return `no rollout found for thread id ${session}`
  const at = turns.findIndex(turn => turn.id === lastTurn)
  if (at < 0) return `turn not found: ${lastTurn}`
  save(fork, turns.slice(0, at + 1))
  return null
}
