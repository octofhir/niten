import {
  folder,
  project,
  release,
  work,
  counts,
  historyEdit,
  show,
  validate,
  txServer,
} from '../../../entities/workspace/index.ts'
import { I } from '../../../shared/ui/index.ts'
import { SaveButton } from '../../../features/review-versions/index.ts'

export function Header() {
  return (
    <header>
      <div class="brand">
        <svg width="30" height="30" viewBox="0 0 32 32">
          <path fill="#9985fc" d="M2 7l8-4v22l-8 4z" />
          <path fill="#c8b9ff" d="M10 3l12 13v13L10 16z" />
          <path fill="#7962ef" d="M22 7l8-4v22l-8 4z" />
        </svg>
        Niten
      </div>
      <span class="slash">/</span>
      <button class="workspace" onClick={() => show('Workspace')}>
        <I n="FolderOpen" />
        <span>{folder()?.title || work().guide?.title || 'Clinical Core'}</span>
        <I n="ChevronDown" s={13} />
      </button>
      <button class="version" disabled={!!project} title={project ? "FHIR version from the guide" : "Switch FHIR release"} onClick={() => show('FHIR release')}>
        {release}
        <I n="ChevronDown" s={11} />
      </button>
      <div class="spacer" />
      <SaveButton />
      <div class="history">
        <button title="Undo (⌘ Z)" disabled={!counts()[0]} onClick={() => historyEdit()}>
          <I n="Undo2" />
        </button>
        <button title="Redo (⌘ ⇧ Z)" disabled={!counts()[1]} onClick={() => historyEdit(true)}>
          <I n="Redo2" />
        </button>
      </div>
      <button
        class={'tx-switch ' + (txServer() ? 'gold' : 'border')}
        aria-label={txServer() ? 'Remote terminology' : 'Terminology'}
        title={txServer() || 'Manage value sets and code systems'}
        onClick={() => show('Terminology')}
      >
        <I n="Database" s={14} />
        <span>{txServer() ? 'Remote terminology' : 'Terminology'}</span>
      </button>
      <button class="border" onClick={validate}>
        <I n="Play" s={14} />
        Validate
      </button>
      <button class="primary" onClick={() => show('Export')}>
        <I n="Download" s={15} />
        Export
        <I n="ChevronDown" s={13} />
      </button>
    </header>
  )
}
