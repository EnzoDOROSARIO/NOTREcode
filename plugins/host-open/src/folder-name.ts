/**
 * A folder as a person names it (owner round 44: a raw `thread-9037b303-…` is useless): a thread's own workspace
 * (`thread-<id>`) is "<project> own workspace", its project from the default `<project>-threads` parent, else "Own
 * workspace"; any other folder is its last segment. The full path stays for the tooltip and Copy path.
 */
export const folderName = (folder: string): string => {
  const segments = folder.split(/[/\\]/u).filter(segment => segment !== '')
  const last = segments.at(-1) ?? folder
  if (!last.startsWith('thread-')) return last
  const parent = segments.at(-2) ?? ''
  const project = parent.endsWith('-threads') ? parent.slice(0, -'-threads'.length) : ''
  return project === '' ? 'Own workspace' : `${project} own workspace`
}
