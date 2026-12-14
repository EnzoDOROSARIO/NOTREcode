import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { Schema } from 'effect'

export const TurnScope = Schema.Literals(['all', 'users', 'questions', 'errors', 'edits'])
export type TurnScope = typeof TurnScope.Type

export const turnScopeLabels = {
  all: 'All turns',
  users: 'User/Agent messages',
  questions: 'Questions',
  errors: 'Errors',
  edits: 'File edits',
} satisfies Readonly<Record<TurnScope, string>>

export const turnUrl = PanelUrl.make({ plugin: 'thread', fields: { turnScope: TurnScope }, defaults: { turnScope: 'all' } })
