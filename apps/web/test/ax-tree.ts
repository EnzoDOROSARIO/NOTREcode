import { PageAccessibilitySnapshot } from '@notrecode/webmcp/contracts'
import { Schema } from 'effect'

/** `Accessibility.getFullAXTree`'s answer, decoded for the fields the comparison reads. */
export const AxTree = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      ignored: Schema.optionalKey(Schema.Boolean),
      role: Schema.optionalKey(Schema.Struct({ value: Schema.optionalKey(Schema.String) })),
      name: Schema.optionalKey(Schema.Struct({ value: Schema.optionalKey(Schema.String) })),
    }),
  ),
})

/** The `role|name` pairs Chromium's own tree carries: the approximation is checked against the browser, not only against itself. */
export const platformNames = (tree: typeof AxTree.Type) =>
  new Set(
    tree.nodes.flatMap(entry =>
      entry.ignored === true || entry.role?.value === undefined || entry.name?.value === undefined || entry.name.value === ''
        ? []
        : [`${entry.role.value}|${entry.name.value.replace(/\s+/gu, ' ').trim()}`],
    ),
  )

/** The roles both trees name the same way; `img` is the one the DOM says and the platform calls `image`. */
const sharedRoles = new Set(['button', 'link', 'heading', 'textbox', 'searchbox', 'combobox', 'dialog', 'navigation', 'main', 'list', 'listitem'])
const platformRole = (role: string) => (role === 'img' ? 'image' : role)

/** The snapshot's named nodes in a role both trees share, and those of them Chromium's tree does not carry. */
export const compareWithPlatform = (snapshot: typeof PageAccessibilitySnapshot.Type, platform: ReadonlySet<string>) => {
  const named = snapshot.nodes.flatMap(entry =>
    entry.name === undefined || !sharedRoles.has(entry.role) ? [] : [{ role: platformRole(entry.role), name: entry.name }],
  )
  return { named, missing: named.filter(entry => !platform.has(`${entry.role}|${entry.name}`)) }
}
