/** The time every command prints (`2026-11-28T10:11:12.131Z`): one spelling, so a plugin's line and a core command's agree. */
export const isoTime = (millis: number): string => new Date(millis).toISOString()
