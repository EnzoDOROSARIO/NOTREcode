/**
 * Mechanical checks on the files every agent reads first (AGENTS.md, PRINCIPLES.md, each `.agents/skills` SKILL.md and
 * its references): the skills index matches `.agents/skills/`, and every relative link still resolves after a plan is
 * renamed or retired by `complete-plan` or a skill is adopted without some of its files.
 * Adapted from the dshfiles AGENTS.md "Skills" section (same author, MIT); the check is new.
 */
export class AgentsMd {
  /**
   * Skill names listed under `## Skills`: the backticked names that open each list item (`1. \`a\`, \`b\` — …`). Prose
   * paragraphs in the section (shared skills from `~/.agents/skills`) are not part of the index.
   */
  static skillIndex(text: string): ReadonlyArray<string> {
    const section = /^## Skills\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? ''
    const names: Array<string> = []
    for (const line of section.split('\n')) {
      const lead = /^\s*(?:\d+\.|-)\s+((?:`[a-z0-9-]+`(?:,\s*)?)+)/.exec(line)?.[1]
      if (lead === undefined) continue
      for (const match of lead.matchAll(/`([a-z0-9-]+)`/g)) if (match[1] !== undefined) names.push(match[1])
    }
    return names
  }

  /** Relative link targets outside code fences, without their `#anchor`; URLs and in-page anchors are skipped. */
  static relativeLinks(text: string): ReadonlyArray<string> {
    const prose = text.replace(/^```[\s\S]*?^```/gm, '')
    const targets: Array<string> = []
    for (const match of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1]
      if (target === undefined || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue
      targets.push(target.split('#')[0] ?? target)
    }
    return targets
  }
}
