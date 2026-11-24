import 'yumcss:css'
import { Layer } from 'effect'
import { Runtime } from 'foldkit'
import { browserStore } from '../../src/browser-store.ts'
import { WorkbenchStore } from '../../src/store.ts'
import { application } from './app.ts'

const container = document.getElementById('app')
if (container === null) throw new Error('the demo page has no #app element; restore index.html.')
const resources = Layer.succeed(WorkbenchStore, browserStore({ key: 'maocode.workbench.demo', storage: localStorage }))
Runtime.run(Runtime.makeApplication({ ...application, container, resources }))
