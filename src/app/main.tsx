import './styles/base.css'
import './styles/layout.css'
import './styles/dialogs.css'
import { render } from '@solidjs/web'
import { EditorPage } from '../pages/editor/index.ts'
import './styles/responsive.css'

document.getElementById('opening')?.remove()
render(() => <EditorPage />, document.getElementById('app')!)
