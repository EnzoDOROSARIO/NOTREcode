import { iconMasks } from '@notrecode/web-plugin/icons'

/**
 * The icons a rail folder may wear instead of the preview of its views (owner round 31, r31-img6): the shell declares
 * them, the layout keeps the picked name, and `page.rail.folder.icon` takes one of these names.
 */
const names = ['folder', 'bookmark', 'book', 'package', 'target', 'chart', 'terminal', 'users', 'mail', 'branch', 'kanban', 'wrench'] as const

export class RailFolderIcons {
  static readonly names = names
  static readonly all = names.map(name => ({ name, icon: iconMasks[name] }))
}
