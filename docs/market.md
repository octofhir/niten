# Where Niten can help IG authors

Start with teams that keep FHIR Shorthand (FSH) in Git and review profiles with people who prefer a visual editor. Test whether a reviewer can explain **which rule changed, where it came from and which examples now fail** before committing a change.

Niten already [compares examples with the immediate parent](authoring.md#first-profile), previews package migrations and [checks revisions on agent edits](agents.md#preview-an-edit). The [last-edit check](authoring.md#review-a-rule-change) adds a comparison with the immediately preceding local result. The [saved comparison](comparison.md) now covers arbitrary retained pairs. A failure against a child alone may predate the edit. Keep both comparisons visible and identify the baseline by name and version.

## What authors already have

| Tool | Documented capability | Implication for Niten |
| --- | --- | --- |
| Firely Forge | Authors can [pin a parent from a package](https://docs.fire.ly/projects/Forge/features/CreateDerivedProfiles.html), [edit a tree or grid](https://docs.fire.ly/projects/Forge/features/EditProfiles.html) and [configure discriminators](https://docs.fire.ly/projects/Forge/features/DefineSlices.html). | Put the source of each effective constraint next to the editable field. Link a failing example to that exact slice. |
| Simplifier.net | The [project editor](https://simplifier.net/organization/firely/news/176) previews FSH. [Project features](https://simplifier.net/features) include resource history, diffs and GitHub synchronization. | Work on uncommitted local changes. Produce a reviewable patch that fits the team's existing pull request. |
| SUSHI and GoFSH | [SUSHI](https://github.com/FHIR/sushi) compiles FSH and documents gaps in checking FHIRPath expressions, terminology and slice membership. [GoFSH](https://github.com/FHIR/GoFSH) can run SUSHI again and compare outputs with `--fshing-trip`. | Test actual synthetic examples alongside the round trip. Distinguish compilation, example checks and incomplete validation. |
| HL7 IG Publisher | [Publisher parameters](https://hl7.org/fhir/tools/en/ValueSet-ig-parameters.html) support comparison with a published release. | Give local feedback as the author edits. Offer a separate check against a pinned Publisher build before release. |
| Aidbox | [Aidbox documentation](https://www.health-samurai.io/docs/aidbox/modules/profiling-and-validation) describes package inspection, differential and snapshot views, ValueSet expansion and testing profiles on a running server. | Let users trace the same canonical URL and version through the offline package, profile and terminology views. A separate product named “Aidbox Profile Editor” could not be verified from this documentation. |
| Kodjin FHIR Profiler | [Kodjin](https://docs.kodjin.com/kodjin-fhir-profiler/) documents browser and VS Code editing, snapshot and Must Support tables and configurable validation endpoints. | Make the current view and validation source explicit. Keep the route from a finding to a rule short. |

## Real reports to turn into regression cases

| Report | Test to add |
| --- | --- |
| An author reported that an explicit Must Support flag on a slice child disappeared from the differential when it matched the shared rule. [SUSHI #1666](https://github.com/FHIR/sushi/issues/1666) | Try both a newly declared and an inherited slice. Compare the written rule, compiled differential and effective snapshot separately. Warn before regenerating FSH when the source cannot be preserved. |
| A user reported a change in `contained` slice maxima between Publisher 3.0.3 and 3.0.11, with an example subsequently rejected. [IG Publisher #1528](https://github.com/HL7/fhir-ig-publisher/issues/1528) | Record tool versions, compare the generated elements by full ID, preserve ordered slice sequences and rerun the same example with both snapshots. Surface disagreements. |
| An author could see the intended extension discriminator in SUSHI output but the IG build could not evaluate it. [FHIR Zulip, December 2021](https://chat-archive.fhir.org/stream/215610-shorthand/topic/slicing.20with.20complex.20.24this.html) | Use a choice narrowed to Reference and a nested discriminator. Show the failing stage, discriminator path and example location. Mark unsupported evaluation as incomplete. |
| Authors traced a build failure to missing identifiers in package resources after working around an unresolved guide URL. [FHIR Zulip, August 2020](https://chat-archive.fhir.org/stream/179252-IG-creation/topic/Simplifier.20Packages.2C.20the.20IG.20Publisher.20and.20SUSHI.html) | Unpack the exported archive into a clean offline cache. Check identities, declared dependencies and terminology references with only the supplied artifacts and pinned packages. |

These are individual reports and vendor documentation reviewed in December 2026. The Zulip examples come from the public archive. They establish historical failure modes. The review did not independently reproduce the upstream issues, measure demand or benchmark the tools.

## First pilot

1. **Review a local change.** Give an author a synthetic parent and child, a passing example and a pre-existing failure. Tighten one rule. Ask the author to identify the new failure, its source and the unaffected example. Compare the editor and CLI verdicts, including warnings and unknowns.
2. **Return to Git.** Start with one editable FSH rule and a second generated through a RuleSet. Preview a minimal patch for the first, leaving comments and unrelated files byte-identical. Require review for ambiguous origins. Recompile in a temporary directory and compare the results with the intended edit. Current [FSH import and export limits](roundtrip.md) still apply.
3. **Repeat from a clean checkout.** Ship the synthetic fixture, pinned versions and a reproducible check. Ask a second reviewer to repeat the task offline after initial setup. Record setup time, time to identify the responsible rule, incorrect attributions and unintended file changes. Require zero silent changes before enabling writes by default.

Use the same small project in a README walkthrough and a downloadable demo. A static report can demonstrate the review workflow without accepting uploads or running a hosted validator.
