# FHIR base definitions

| Release | HL7 package | Definitions | Snapshot elements |
| --- | --- | ---: | ---: |
| R4 | `hl7.fhir.r4.core#4.0.1` | 209 | 7,675 |
| R5 | `hl7.fhir.r5.core#5.0.0` | 231 | 9,555 |
| R6 preview | `hl7.fhir.r6.core#6.0.0-ballot5` | 203 | 8,250 |

The browser loads only the selected projection. Both generation scripts below accept the corresponding unpacked package path. R5 and R6 use `src/entities/workspace/config/core-r5.json` and `src/entities/workspace/config/core-r6.json`, with matching terminology in the Rust worker. The preliminary R6 package includes seven definitions still marked ballot4. See the explicit allowlist in the generator.

## R4 catalogue

Niten builds [the catalogue](../src/entities/workspace/config/core.json) from the local
[`hl7.fhir.r4.core` package, version 4.0.1](https://hl7.org/fhir/R4/).
The package manifest credits HL7 Inc and declares
[CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/).
Each entry retains the canonical URL of its source StructureDefinition.

The catalogue contains 7,675 snapshot elements in 148 resource definitions,
41 complex types and 20 primitive types. The four abstract bases are
`Resource`, `DomainResource`, `Element` and `BackboneElement`. The generator
excludes logical models and profiles derived by constraint.

## Using the catalogue

Look up a FHIR type by name, such as `Patient`. Each entry has `url`, `kind`
and an ordered `elements` array. The first element is the snapshot root.
For `Patient.name`, follow `type[0].code` to `HumanName` and look up
`HumanName.family` to edit the family name. Keep choice paths such as
`Observation.value[x]` intact.

Each element preserves `id`, `path`, `min`, `max`, `type`, `short`,
`definition`, `binding`, `isModifier` and `mustSupport` when present.
The 55 elements that refer to another element keep `contentReference`.
Resolve the fragment against element IDs in the same snapshot and expand
only on demand. For example, `Questionnaire.item.item` points back to
`#Questionnaire.item`. Bindings and type entries retain their FHIR extensions.

This projection supports field selection and editing. For full validation,
load the original StructureDefinitions, which also contain invariants,
slicing rules and other constraints.

## Rebuilding

From the project root, point the script at the unpacked directory containing
`package.json` and the `StructureDefinition-*.json` files. The script works
offline with Node.js built-ins. Run the second command to verify the checked-in
catalogue without writing any files.

```sh
core="$HOME/.fhir/packages/hl7.fhir.r4.core#4.0.1/package"
node scripts/generate-core.mjs "$core"
node scripts/generate-core.mjs "$core" --check
```

## Terminology projection

The separate Rust catalogue in `engine/src/r4-terms.json` comes from the same CC0 package. It includes 223 ValueSet definitions and 214 complete CodeSystem projections referenced by required bindings. Definitions can still depend on systems absent from the package. This projection keeps code hierarchy, case sensitivity and versions. It omits displays, designations, properties and large or complex selections. Use a full workspace system for property filters. A workspace resource takes precedence over the built-in projection of the same type and URL. A version mismatch is unresolved.

```sh
core="$HOME/.fhir/packages/hl7.fhir.r4.core#4.0.1/package"
node scripts/generate-terminology.mjs "$core" --check
```

Omit `--check` to regenerate and rebuild the Rust binary. TermSquid Core is pinned to a Git revision in Cargo.lock. It selects [UCUM 0.9.5](terminology-decision.md) in this worker. No TermSquid backend, database or local server is needed.

## Snapshot export

Use **Export → StructureDefinition with snapshot** or request format `snapshot` in CLI and MCP export. Niten rebuilds the selected StructureDefinition from the current differential, its parent chain and the matching full HL7 elements. The download includes both differential and snapshot. An imported snapshot on an authored profile is ignored. Regenerating does not change the workspace.

The gzipped catalogues under `catalogs/` contain the full base elements, including invariants, mappings and base cardinalities. They come from the same HL7 CC0 packages as the editor projections. The core generator writes and checks both representations. The executable embeds the release catalogues for snapshot generation in the editor, CLI and MCP server.

This is an initial implementation for resource constraints and extensions. It expands constrained datatype paths and backbone slices on demand. Recursive content references stay as references. When a package differential uses an unavailable path such as a typed choice, Niten can overlay the local differential on the published parent snapshot. This requires installed packages matching all pinned parents and versions. Unresolved paths block export. Review complex type slicing, mappings, extension contexts and inherited metadata with an independent IG publisher before publishing. Full equivalence with the HL7 snapshot generator has not been established.
