/**
 * Where `installation.restore` stages a database for the runtime that has it open (`<sqlite>.restore`). The plugin writes
 * it, the runtime's boot swaps it in before SQLite opens, so the name is the one thing both sides share.
 */
export const stagedDatabase = (sqlite: string) => `${sqlite}.restore`
