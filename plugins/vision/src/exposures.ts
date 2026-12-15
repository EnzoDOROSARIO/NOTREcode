import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { visionLook } from './contracts.ts'

/** `vision.look` on every channel: agent and MCP tool (what a text-only CLI runtime calls), `notre vision look`, palette. */
const entries: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: visionLook.id,
    title: 'Describe an image for a model that cannot see',
    cli: { path: ['vision', 'look'], positional: ['image'] },
    render: {
      _tag: 'Text',
      lines: ['{text}', { status: '{model} · {costMicros} µ$ · {image.id|brief:19}{cached|yes: · cached}' }],
    },
  },
]

export const exposures = exposeTools({ name: 'vision', entries })
