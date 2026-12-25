import { treeRule } from '../rule.ts'

/** What one file says about the asking. */
export type AskingFact = 'asks' | 'marked' | 'writes settings'

/** A guard that asks a person, the switch of its plugin marked as a person's, and a settings file written by hand. */
export const askingGuards = treeRule<AskingFact>({
  id: 'asking-guards',
  reads: path => /^(?:plugins|packages)\/[^/]+\/src\/(?!ui\/|cli\/|tui\/|generated\/).*\.ts$/u.test(path),
  scan: file => {
    if (/\bpersonSettings: \[[^\]]*'enabled'/u.test(file.text)) return 'marked'
    if (/\bVerdict\.ask\(/u.test(file.text)) return 'asks'
    return /\b(?:ConfigFile|Store)\.writeJson\(/u.test(file.text) ? 'writes settings' : undefined
  },
})
