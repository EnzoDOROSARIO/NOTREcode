import { Component } from '@effect/ui'
import { IslandParams } from '@maocode/web-plugin'
import type { Panel } from '@maocode/docklayout/tree'
import { Layer } from 'effect'
import type { IslandEntry } from '../effect-ui/islands.ts'

/**
 * The shell root's children that were islands of the Foldkit shell (`views/*-body.ts`): each loads with its first draw,
 * as its island did, so the page's entry chunk carries none of them (`test/bundle-budget.test.ts`).
 */

export const ThreadListChild = Component.lazy('ThreadList', () => import('../views/thread-list-component.ts').then(module => module.ThreadList))
export const UsageChild = Component.lazy('Usage', () => import('../views/usage-component.ts').then(module => module.Usage))
export const TracesChild = Component.lazy('Traces', () => import('../views/traces-component.ts').then(module => module.Traces))
export const ConfigChild = Component.lazy('Config', () => import('../views/config-component.ts').then(module => module.Config))
export const PluginManagerChild = Component.lazy('PluginManager', () => import('../views/plugin-manager-component.ts').then(module => module.PluginManager))
export const PluginsChild = Component.lazy('Plugins', () => import('../views/plugins-component.ts').then(module => module.Plugins))
export const BudgetsChild = Component.lazy('Budgets', () => import('../views/budgets-component.ts').then(module => module.Budgets))
export const ProfilesChild = Component.lazy('Profiles', () => import('../views/profiles-component.ts').then(module => module.Profiles))
export const AccountsChild = Component.lazy('Accounts', () => import('@maocode/ai-accounts/settings-accounts-ui').then(module => module.Accounts))
export const HarnessesChild = Component.lazy('Harnesses', () => import('../views/harnesses-component.ts').then(module => module.Harnesses))
export const BacklogChild = Component.lazy('Backlog', () => import('../views/backlog-component.ts').then(module => module.Backlog))
export const ShortcutsChild = Component.lazy('Shortcuts', () => import('../views/shortcuts-component.ts').then(module => module.Shortcuts))
export const OnboardingChild = Component.lazy('Onboarding', () => import('../views/onboarding-component.ts').then(module => module.Onboarding))
export const PaletteChild = Component.lazy('Palette', () => import('../views/palette-component.ts').then(module => module.PaletteBody))
export const DraftChild = Component.lazy('Draft', () => import('../views/draft-component.ts').then(module => module.Draft))
export const SetupNoticeChild = Component.lazy('SetupNotice', () => import('../views/setup-notice-component.ts').then(module => module.SetupNotice))
export const PickerChild = Component.lazy('Picker', () => import('../views/picker-component.ts').then(module => module.PickerPanel))

/** A panel's params as an island reads them (`IslandParams`): ids and names, so a stored JSON value becomes its text. */
const paramsText = (params: Panel['params']): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(params).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]))

const islandChildren = new Map<string, ReturnType<typeof islandChildOf>>()

const islandChildOf = (entry: IslandEntry, params: Readonly<Record<string, string>>) =>
  Component.lazy(`Island:${entry.id}`, () =>
    entry.load().then(module => module.component.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))),
  )

/** One registered island (`effect-ui/islands.ts`) with a panel's params: one child per entry and params, kept between draws. */
export const islandChild = (entry: IslandEntry, params: Panel['params']) => {
  const text = paramsText(params)
  const key = `${entry.id}\u0000${JSON.stringify(text)}`
  const known = islandChildren.get(key)
  if (known !== undefined) return known
  const made = islandChildOf(entry, text)
  islandChildren.set(key, made)
  return made
}
