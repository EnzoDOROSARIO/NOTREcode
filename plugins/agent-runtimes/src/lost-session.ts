/**
 * What a CLI prints, before any output, when `--resume` names a session its profile no longer holds: Claude Code's
 * wording, Codex's missing thread/rollout, and the session-not-found wording OpenCode, Copilot, pi, Vibe and Command
 * Code use.
 */
const lostSessionPatterns: ReadonlyArray<RegExp> = [
  /No conversation found with session ID/u,
  // Claude Code's answer to `--resume-session-at` when the session no longer holds that message (it was compacted away).
  /No message found with message\.uuid/u,
  // `turn not found` is the app-server's answer to a fork at a turn the session does not hold.
  /thread not found|turn not found|no rollout found for (?:thread|session)|session rollout .* not found/iu,
  /session (?:id )?not found|no session found|unknown session|session (?:does not exist|has expired|is no longer valid)/iu,
]

/** True when a CLI's output says the stored session it was asked to resume is gone. */
export const lostSessionIn = (text: string) => lostSessionPatterns.some(pattern => pattern.test(text))
