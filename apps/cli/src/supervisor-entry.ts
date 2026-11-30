export const supervisorEntryOf = (table: ReadonlyMap<string, () => Promise<unknown>>) => {
  const load = table.get('supervisor')
  if (load === undefined)
    throw new Error(
      'this build ships no supervisor daemon: no plugin declares the "supervisor" entry; enable the processes plugin (mao plugins enable processes) or run a release build',
    )
  return load
}
