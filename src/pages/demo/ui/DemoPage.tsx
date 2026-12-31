import { createDemoSession } from '../model/session.ts'
import './demo.css'
import { Header } from './Header.tsx'
import { Rule } from './Rule.tsx'
import { Scenarios } from './Scenarios.tsx'
import { Checks } from './Checks.tsx'
import { Source } from './Source.tsx'
import { Install } from './Install.tsx'
import { Show } from 'solid-js'
import { initial, encode, type Case } from '../../../entities/scenario/index.ts'
import { I } from '../../../shared/ui/index.ts'

const repo = 'https://github.com/octofhir/niten'

export function DemoPage(props: { cases: Case[]; logo: string }) {
  const session = createDemoSession(props.cases)
  const { cases, selection, install, proposed, original, notice, choose, download } = session
  return (
    <Show when={install()} fallback={<Review />}>
      <Install logo={props.logo} back={encode(selection())} />
    </Show>
  )

  function Review() {
    return (
      <>
        <Header logo={props.logo} />
        <Scenarios session={session} />
        <main class="wrap">
          <Rule session={session} />
          <div class="panels">
            <Checks session={session} />
            <Source session={session} />
          </div>
          <div class="continue">
            <button class="link" onClick={() => download('Workspace')}>
              <I n="Download" s={15} />
              Download {proposed() ? 'proposed' : 'original'} workspace
            </button>
            <div class="space" />
            <button
              class="link"
              onClick={() => {
                choose(initial(cases[(cases.indexOf(original()) + 1) % cases.length]))
                window.scrollTo(0, 0)
              }}
            >
              Next scenario <I n="ArrowRight" s={15} />
            </button>
          </div>
          <footer>
            <span>
              <I n="FlaskConical" s={15} />
              Synthetic data · FHIR R4
            </span>
            <span>Checked by Niten at build time · No uploads</span>
            <a href={repo} rel="noopener noreferrer" target="_blank">
              View on GitHub <I n="ArrowUpRight" s={14} />
            </a>
          </footer>
        </main>
        <Show when={notice()}>
          <div class="notice" role="status">
            {notice()}
          </div>
        </Show>
      </>
    )
  }
}
