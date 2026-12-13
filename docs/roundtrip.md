# Editing an FSH project

Niten compiles FHIR Shorthand (FSH) to StructureDefinitions for a single FHIR release and edits the differential. Keep the original source if you need its comments, aliases, rule sets or layout. A workspace backup preserves the imported JSON and examples.

## Use the matching compiler package

Choose the workspace release before importing FSH. The importer uses the corresponding package in `~/.fhir/packages` and checks the release on every generated StructureDefinition. These package versions were tested with SUSHI 3.16.5.

| Workspace | Required local package |
| --- | --- |
| R4 | `hl7.fhir.r4.core#4.0.1` |
| R5 | `hl7.fhir.r5.core#5.0.0` |
| R6 ballot 5 | `hl7.fhir.r6.core#6.0.0-ballot5` |

In Node, call `require('./import-fsh.cjs')(source, onWarning, fhirVersion)`. The optional callback receives compiler warnings. Omit the third argument for R4 or pass the exact version string, for example `'5.0.0'`. SUSHI flags R6 support as experimental. An unsupported compiler or missing package produces an error.

The exporter preserves the existing R4 format. R5 and R6 exports include an explicit `^fhirVersion` rule. Compile them with the matching target release. A caret rule alone cannot select a compiler package. Profiles without a release are treated as R4, and a project cannot combine releases.

## Try a change

Import these two definitions together. The parent slices the identifiers by system. The child requires a value on the medical record number.

```fsh
Profile: IdentifiedPatient
Parent: Patient
Id: identified-patient
* identifier ^slicing.discriminator.type = #value
* identifier ^slicing.discriminator.path = "system"
* identifier ^slicing.rules = #open
* identifier contains mrn 1..1
* identifier[mrn].system = "https://example.org/mrn" (exactly)

Profile: LocalPatient
Parent: IdentifiedPatient
Id: local-patient
* identifier[mrn].value 1..1
```

Open `LocalPatient`, select `identifier → mrn → value` and set Must Support. Export **All definitions · FSH**. The file should contain one `identifier contains mrn` declaration, an inherited reference to `IdentifiedPatient` and a child rule for `identifier[mrn].value` with `MS`. Compile the exported FSH in an empty project to avoid duplicate canonical URLs.

## What the editor resolves

- Each element has its own differential rule and an effective value computed from the selected catalogue and loaded parent profiles. Resetting an override exposes its inherited value. A canonical reference with a version such as `url|1.2` requires a matching definition.
- A slice inherits fields from its group. A reslice such as `Patient.identifier:mrn/official` is addressed in FSH as `identifier[mrn][official]`. New slices retain the group's discriminator and order.
- A choice restricted to one complex type exposes that type's fields. The extension editor and attached simple extensions use the registered extension profile's value type and minimum.
- Project export emits a shared invariant once. Different definitions for the same key need distinct names. Check the diagnostics and search the exported file for `// Unsupported` before relying on the result. These comments preserve information for review. SUSHI ignores them on import.

## Limits and checks

Import accepts resource profiles and extensions in one source. Include local parents and referenced extensions. Separate instances, value sets and code systems into other files before importing. Binding rules can still refer to value sets by canonical URL. To exercise FHIRPath expressions and check value set membership, [validate synthetic examples](agents.md) with the relevant terminology loaded.

Project export excludes pinned package definitions and references them by canonical URL. The local importer loads the selected core package. For an external implementation guide, supply its definitions when compiling the FSH or use a workspace backup to keep the exact package pins.

FSH export uses the differential. It omits generated snapshots. The compiler may infer minimum cardinalities, reorder elements or omit overrides that are identical to an inherited rule. Retain SD JSON for unsupported metadata and complex constraints.

The [round-trip test](../tests/fsh.roundtrip.test.ts) compiles four definitions, edits the resulting differentials, compiles the exported project again and compares every element by ID. It covers nested choices, reslicing, versioned references, extension values, shared invariants and a binding. The [release tests](../tests/fsh.releases.test.ts) also check R5 and R6 fields, extension metadata and CodeableReference targets. The [model tests](../tests/model.test.ts) exercise inheritance and conflict diagnostics. With the local compiler and all three packages installed, run `NITEN_SUSHI_TEST=1 npm test`.
