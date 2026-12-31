import { Show, untrack } from 'solid-js'
import { dialog } from '../../../entities/workspace/index.ts'
import { GettingStarted, Practice } from '../../../features/getting-started/index.ts'
import { FolderDialog } from '../../../features/sync-folder/index.ts'
import { GuideDialog } from '../../../features/edit-guide/index.ts'
import { ImportDialog, ExportFsh } from '../../../features/transfer-fsh/index.ts'
import { AuthorDialog } from '../../../features/edit-constraints/index.ts'
import { PackageDialog } from '../../../features/manage-packages/index.ts'
import { WorkspaceMenu } from './WorkspaceMenu.tsx'
import { ReleaseDialog } from '../../../features/switch-release/index.ts'
import { ExportDialog } from '../../../features/export-profile/index.ts'
import { CreateDefinition, AddComponents } from '../../../features/create-definition/index.ts'
import { AddExtension, AddSlice } from '../../../features/add-slice/index.ts'
import { ResetElement, RestrictTypes, ConstrainValue } from '../../../features/edit-element/index.ts'
import { ExamplesDialog } from '../../../features/edit-examples/index.ts'

export function Dialogs() {
  return (
    <Show when={dialog()} keyed>
      {(title) => untrack(() => renderDialog(title))}
    </Show>
  )
}

function renderDialog(title: string) {
  switch (title) {
    case 'Getting started': return <GettingStarted />
    case 'Practice': return <Practice />
    case 'Workspace': return <WorkspaceMenu />
    case 'FHIR release': return <ReleaseDialog />
    case 'Open IG folder':
    case 'Guide folder':
    case 'View source':
    case 'Review changes':
    case 'Undo file save': return <FolderDialog mode={title} />
    case 'Import': return <ImportDialog />
    case 'Export': return <ExportDialog />
    case 'Project FSH':
    case 'Export FSH':
    case 'Copy FSH': return <ExportFsh initial={title} />
    case 'Build IG package':
    case 'Edit guide pages': return <GuideDialog editing={title === 'Edit guide pages'} />
    case 'Packages':
    case 'Package source': return <PackageDialog source={title === 'Package source'} />
    case 'Add invariant':
    case 'Edit invariant':
    case 'Value set binding':
    case 'Terminology': return <AuthorDialog title={title} />
    case 'Start a profile':
    case 'New profile':
    case 'New child profile':
    case 'New extension': return <CreateDefinition title={title} />
    case 'Add components': return <AddComponents />
    case 'Add extension': return <AddExtension />
    case 'Add slice': return <AddSlice />
    case 'Reset element': return <ResetElement />
    case 'Restrict types': return <RestrictTypes />
    case 'Fixed or pattern value': return <ConstrainValue />
    case 'Edit examples': return <ExamplesDialog />
  }
}
