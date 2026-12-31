import { createSignal, For, onCleanup, Show } from 'solid-js'
import logo from '../public/favicon.svg?url'
import { I } from '../src/icons'
import release from './release.json'
import './install.css'

const repo = 'https://github.com/octofhir/niten'
const source = repo + '/releases/tag/v' + release.version
const downloads = repo + '/releases/download/v' + release.version + '/'
const size = (file: keyof typeof release.files) => Math.ceil(release.files[file] / 1_000_000) + ' MB'
const guide = repo + '/blob/main/docs/start.md'
const platforms = [
  {
    id: 'mac',
    name: 'macOS',
    target: 'Apple silicon · macOS 11 or later',
    file: 'Niten-macOS-Apple-Silicon.zip',
    open: 'Open the ZIP and drag Niten to Applications. Double-click Niten to open the editor in your browser.',
    keep: 'Use the Niten icon in the menu bar to reopen the editor, copy its address or quit.',
    note: 'This build has no Apple notarization. Check About This Mac for an Apple chip. Intel Macs need a separate build.',
  },
  {
    id: 'windows',
    name: 'Windows',
    target: '64-bit · Intel or AMD',
    file: 'niten.exe',
    open: 'Move niten.exe to a folder you can keep. Double-click it to open the editor in your browser.',
    keep: 'Minimize the Niten window while you work. Open Niten reopens the tab. Quit Niten stops the editor.',
    note: 'This build has no publisher signature. It runs under your own account without an installer.',
  },
  {
    id: 'linux',
    name: 'Linux',
    target: 'Ubuntu 24.04 · Intel or AMD 64-bit',
    file: 'Niten-Linux-amd64.deb',
    open: 'Open the .deb in your software installer and choose Install. Then open Niten from the applications menu.',
    keep: 'Keep the Niten window open while you work. Choose Open Niten to reopen the tab or Quit Niten to stop.',
    note: 'The installer also sets up the desktop controls. Installing a system package may require administrator approval.',
  },
] as const
export const isStart = (hash: string) => hash === '#start' || hash.startsWith('#start/')
function currentPlatform() {
  const requested = location.hash.split('/')[1]
  const system = navigator.platform
  const detected = system.startsWith('Win') ? 'windows' : system.startsWith('Linux') ? 'linux' : 'mac'
  return platforms.find((p) => p.id === requested) ?? platforms.find((p) => p.id === detected)!
}

export function Install(props: { back: string }) {
  const [os, select] = createSignal(currentPlatform())
  const sync = () => select(currentPlatform())
  window.addEventListener('hashchange', sync)
  onCleanup(() => window.removeEventListener('hashchange', sync))
  const portable = 'niten-linux-x64.tar.gz'
  return (
    <>
      <header>
        <div class="wrap top">
          <div class="brand">
            <img src={logo} width="35" height="35" alt="" />
            Niten
          </div>
          <span class="demo-tag">v{release.version}</span>
          <div class="space" />
          <a class="link" href={props.back}>
            <I n="ArrowLeft" />
            Back to demo
          </a>
        </div>
      </header>
      <main class="wrap install">
        <h1>Run Niten on your computer</h1>
        <p>
          Open your own FHIR profiles and guides in your usual browser. Your work and revision history stay on
          this computer.
        </p>
        <div role="group" aria-label="Operating system" class="platforms">
          <For each={platforms}>
            {(p) => (
              <button
                aria-pressed={os() === p ? 'true' : 'false'}
                onClick={() => {
                  select(p)
                  history.replaceState(null, '', '#start/' + p.id)
                }}
              >
                {p.name}
              </button>
            )}
          </For>
        </div>
        <div class="setup" aria-live="polite">
          <div class="package">
            <span class="os">
              <I n="Monitor" s={19} />
              Niten for {os().name}
            </span>
            <p>{os().target}</p>
            <a class="primary" href={downloads + os().file} rel="noreferrer">
              <I n="Download" />
              Download for {os().name}
            </a>
            <div class="file-name">
              {os().file} · {size(os().file)}
            </div>
            <small>Niten {release.version} · No account needed</small>
            <p class="offline">
              The editor and sample Patient work offline. You can download FHIR definitions later for FSH
              imports.
            </p>
            <Show when={os().id === 'linux'}>
              <details>
                <summary>Prefer a portable file?</summary>
                <a href={downloads + portable} rel="noreferrer">
                  Download .tar.gz · {size(portable)}
                </a>
                <p>
                  Extract the archive and run <code>./niten</code> in that folder. Keep the terminal open.
                  Ctrl+C stops Niten.
                </p>
              </details>
            </Show>
          </div>
          <div class="steps">
            <h2>From download to your first check</h2>
            <ol>
              <li>
                <strong>Open Niten</strong>
                <p>{os().open}</p>
              </li>
              <li>
                <strong>Try a rule</strong>
                <p>
                  Choose <b>Try a rule</b> on the welcome screen. Require a use for each Patient identifier
                  and see which example fails. Practice leaves your project untouched.
                </p>
              </li>
              <li>
                <strong>Return to your work</strong>
                <p>{os().keep} Wait for changes to save before quitting.</p>
              </li>
            </ol>
          </div>
        </div>
        <div class="compatibility">
          <I n="Info" />
          <p>
            {os().note} If installation is blocked, check with your IT team or{' '}
            <a href={props.back}>use the synthetic demo</a>.
          </p>
        </div>
        <footer>
          <a href={guide} target="_blank" rel="noopener noreferrer">
            <I n="BookOpen" s={15} />
            Startup help
          </a>
          <a href={repo + '/issues/new'} target="_blank" rel="noopener noreferrer">
            Give feedback <I n="ExternalLink" s={14} />
          </a>
          <a href={source} target="_blank" rel="noopener noreferrer">
            Release notes <I n="ExternalLink" s={14} />
          </a>
        </footer>
      </main>
    </>
  )
}
