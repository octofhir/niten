import { render } from '@solidjs/web'
import { DemoPage } from '../src/pages/demo/index.ts'
import { type Case } from '../src/entities/scenario/index.ts'
import logo from '../public/favicon.svg?url'
import data from './cases.json'

render(() => <DemoPage cases={data as Case[]} logo={logo} />, document.getElementById('demo')!)
