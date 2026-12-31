// The Rust commands in the CLI are synchronous. Keep them off the HTTP event
// loop so saving another edit never waits for two rounds of validation.
import { parentPort, workerData } from 'node:worker_threads'
import { run } from './tools.mjs'
import { releaseOf } from '../src/releases.ts'

const profiles = new Map()
try {
  const { before, after, fhirVersion, preferred, examplesFrom } = workerData
  const workspace = before.workspace,
    other = after.workspace
  for (const w of [workspace, other])
    if (releaseOf(w.profiles) !== fhirVersion) throw Error('Workspace release mismatch.')
  for (const w of [other, workspace]) {
    for (const { name, type, url } of w.profiles) {
      if (!profiles.has(url)) profiles.set(url, { name, type, url })
    }
  }
  const url = profiles.has(preferred) ? preferred : other.profiles[0].url
  const report = run('compare', { workspace, other, url, examplesFrom })
  parentPort.postMessage({
    profiles: [...profiles.values()],
    report: { from: before.revision, to: after.revision, ...report },
  })
} catch (e) {
  parentPort.postMessage({ profiles: [...profiles.values()], problem: e.message })
}
