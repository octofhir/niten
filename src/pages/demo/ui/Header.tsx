import { I } from '../../../shared/ui/index.ts'

export function Header(props: { logo: string }) {
  let info!: HTMLDialogElement
  return (
    <>
      <header>
        <div class="wrap top">
          <div class="brand">
            <img src={props.logo} width="35" height="35" alt="" />
            Niten
          </div>
          <span class="demo-tag">
            <span class="wide">Interactive </span>demo
          </span>
          <span class="disclosure">Synthetic data · FHIR R4</span>
          <div class="space" />
          <button aria-label="How it works" onClick={() => info.showModal()}>
            <I n="Info" />
            <span class="wide">How it works</span>
          </button>
          <a class="primary" href="#start">
            Run locally <I n="Download" />
          </a>
        </div>
      </header>
      <dialog ref={info} aria-labelledby="help-title">
        <div class="dialog-head">
          <h2 id="help-title">How to review a rule</h2>
          <button aria-label="Close" onClick={() => info.close()}>
            <I n="X" />
          </button>
        </div>
        <ol>
          <li>
            Choose one of three FHIR R4 profiles. Switch between the original and proposed rule to see what
            changes.
          </li>
          <li>
            Pick an example to inspect its JSON. A new failure means that the same resource passed before the
            change. Warnings still count as valid.
          </li>
          <li>
            Try the suggested change to the failing example and compare the results again. Use Undo to reset
            the example.
          </li>
          <li>
            Read the rule in FHIR Shorthand (FSH). The patch compares both versions. Download a workspace to
            continue in Niten.
          </li>
        </ol>
        <p>
          All examples are synthetic. Niten checked both versions when this site was built. This page switches
          between those results. There are no uploads or saved edits.
        </p>
        <p>
          For your own guide, use the <a href="#start">local editor</a>. Back up your project before importing
          a workspace.
        </p>
      </dialog>
    </>
  )
}
