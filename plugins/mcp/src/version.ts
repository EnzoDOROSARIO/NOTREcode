/** FNV-1a, 32 bits: enough to tell tool schemas apart in an operation version. */
const hashOf = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export const versionOf = (parts: ReadonlyArray<string>) => `1.0.0+${hashOf(parts.join('\n'))}`
