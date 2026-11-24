/** Page sources that are not plain files: the guide with its includes expanded, the golden rules section of AGENTS.md. */

/** `<!-- include: hello-plugin/src/plugin.ts -->` becomes that file as a fenced block: the guide shows the code its test runs. */
const expandIncludes = (markdown: string, read: (relative: string) => string | undefined) =>
  markdown.replace(/<!-- include: ([^\s]+) -->/gu, (_, file: string) => {
    const text = read(file)
    if (text === undefined) throw new Error(`the guide includes ${file}, which does not exist: fix the include path or restore the file`)
    const language = file.split('.').at(-1) ?? ''
    return `[\`${file}\`](${file})\n\n\`\`\`${language}\n${text.trimEnd()}\n\`\`\``
  })

/** The `## Golden rules` section of AGENTS.md, down to the next second-level heading. */
const goldenRules = (agents: string) => {
  const start = agents.indexOf('## Golden rules')
  if (start === -1) return '# Golden rules\n\nAGENTS.md has no "Golden rules" section.\n'
  const end = agents.indexOf('\n## ', start + 1)
  return `# Golden rules\n\nFrom AGENTS.md: the user's \`MUST\`s every change keeps.\n\n${agents.slice(start + '## Golden rules'.length, end === -1 ? undefined : end).trim()}\n`
}

/** Expand the guide's includes, extract AGENTS.md's golden rules. */
export const Site = { expandIncludes, goldenRules }
