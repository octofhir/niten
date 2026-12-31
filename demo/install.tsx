import { createSignal, For, onCleanup, Show } from 'solid-js'
import logo from '../public/favicon.svg?url'
import { I } from '../src/icons'
import './install.css'

type Artifact = { id: number; size: number; expires: string }
declare const __NITEN_PREVIEW__: { run: number; files: Record<string, Artifact> } | null
const repo = 'https://github.com/octofhir/niten'
const run = __NITEN_PREVIEW__
const builds = repo + '/actions/workflows/binary.yml?query=branch%3Amain+is%3Asuccess'
const source = run ? repo + '/actions/runs/' + run.run : builds
const guide = repo + '/blob/main/docs/start.md'
const platforms = [
  {
    id: 'mac',
    name: 'macOS',
    target: 'Apple silicon · M series',
    file: 'Niten-macOS-Apple-Silicon.zip',
    open: 'Open the ZIP and drag Niten to Applications. Double-click Niten to open the editor in your browser.',
    keep: 'Use the Niten icon in the menu bar to reopen the editor, copy its address or quit.',
    note: 'This preview has no Apple notarization. Check About This Mac for an Apple chip. Intel Macs need a separate build.',
  },
  {
    id: 'windows',
    name: 'Windows',
    target: '64-bit · Intel or AMD',
    file: 'niten.exe',
    open: 'Move niten.exe to a folder you can keep. Double-click it to open the editor in your browser.',
    keep: 'Minimize the Niten window while you work. Open Niten reopens the tab. Quit Niten stops the editor.',
    note: 'This preview has no publisher signature. It runs under your own account without an installer.',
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
]
export const isStart = (hash: string) => hash === '#start' || hash.startsWith('#start/')
function currentPlatform() {
  const requested = location.hash.split('/')[1]
  const system = navigator.platform
  const detected = system.startsWith('Win') ? 'windows' : system.startsWith('Linux') ? 'linux' : 'mac'
  return platforms.find((p) => p.id === requested) ?? platforms.find((p) => p.id === detected)!
}

function artifact(file: string) {
  const item = run?.files[file]
  if (!item || !(Date.parse(item.expires) > Date.now())) return
  return {
    url: source + '/artifacts/' + item.id,
    size: Math.ceil(item.size / 1_000_000) + ' MB',
    expiry: new Date(item.expires).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }),
  }
}

export function Install(props: { back: string }) {
  const [os, select] = createSignal(currentPlatform())
  const sync = () => select(currentPlatform())
  window.addEventListener('hashchange', sync)
  onCleanup(() => window.removeEventListener('hashchange', sync))
  const build = () => artifact(os().file)
  const portable = artifact('niten-linux-x64.tar.gz')
  return (
    <>
      <header>
        <div class="wrap top">
          <div class="brand">
            <img src={logo} width="35" height="35" alt="" />
            Niten
          </div>
          <span class="demo-tag">
            <span class="wide">Desktop </span>preview
          </span>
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
            <Show
              when={build()}
              fallback={
                <>
                  <a class="primary" href={builds} rel="noopener noreferrer" target="_blank">
                    Find a test build <I n="ArrowUpRight" />
                  </a>
                  <p>
                    There is no current download on this page. Look for <b>{os().file}</b> under Artifacts in
                    a successful build.
                  </p>
                </>
              }
            >
              <a class="primary" href={build()?.url} rel="noopener noreferrer" target="_blank">
                <I n="Download" />
                Download for {os().name}
              </a>
              <div class="file-name">
                {os().file} · {build()?.size}
              </div>
              <small>Temporary download · expires {build()?.expiry}</small>
            </Show>
            <p class="login">
              <a href="https://github.com/login" target="_blank" rel="noopener noreferrer">
                Sign in to GitHub
              </a>{' '}
              before downloading. You can use Niten offline after that.
            </p>
            <Show when={os().id === 'linux' && portable}>
              <details>
                <summary>Prefer a portable file?</summary>
                <a href={portable?.url} rel="noopener noreferrer" target="_blank">
                  Download .tar.gz · {portable?.size}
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
          <a href={source} target="_blank" rel="noopener noreferrer">
            Build details <I n="ExternalLink" s={14} />
          </a>
        </footer>
      </main>
    </>
  )
}
