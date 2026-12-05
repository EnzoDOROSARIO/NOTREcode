// operations-graph.js is a classic script the Operations frame loads on first use; importing it publishes
// `globalThis.operationsGraph`.
interface PlanStep {
  readonly contribution: string
  readonly plugin: string
  readonly phase: string
  readonly scope: string
  readonly band?: string
  readonly placedBy: ReadonlyArray<string>
}

interface Plan {
  readonly operationId: string
  readonly generation: number
  readonly planHash: string
  readonly direct: boolean
  readonly steps: ReadonlyArray<PlanStep>
  readonly impl: {
    readonly winner: string
    readonly previous?: string
    readonly shadowed: ReadonlyArray<{ readonly contribution: string; readonly lostBecause: string }>
  }
  readonly skipped: ReadonlyArray<{ readonly contribution: string; readonly why: string }>
}

interface GraphNode {
  readonly contribution: string
  readonly plugin: string
  readonly name: string
  readonly index: number | null
  readonly reason: string
  readonly state: 'runs' | 'wins' | 'shadowed' | 'skipped'
}

interface GraphLane {
  readonly phase: string
  readonly role: string
  readonly note: string
  readonly nodes: ReadonlyArray<GraphNode>
}

interface OperationsGraph {
  readonly lanes: (plan: Plan) => ReadonlyArray<GraphLane>
  readonly draw: (plan: Plan, options: { readonly open: (plugin: string) => void }) => HTMLElement
}

declare global {
  var operationsGraph: OperationsGraph
}

export {}
