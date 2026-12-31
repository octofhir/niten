# Editing an FSH project

Niten compiles FHIR Shorthand (FSH) locally with **OctoFHIR Maki**. You edit the resulting profiles and extensions. Niten keeps the source you approved on import, including comments, aliases and shared rules. It never writes back to your project directory.

## Import related files together

1. Choose the FHIR release in the header. Open **Import** and drop the related `.fsh` files together, including local parents, referenced extensions and shared RuleSets. You can also paste FSH.
2. Set **Base URL for new definitions** to your guide’s canonical URL. An explicit `^url` takes precedence.
3. Choose **Review import**. If prompted, select **Download and check**. Click a diagnostic’s file and line to jump to the rule. Review the names, URLs and warnings.
4. Choose **Add to project** to save the definitions and source together. Existing profiles and examples stay in place. A workspace JSON import replaces the project instead.

Each import accepts 1–100 UTF-8 files with unique names ignoring case, up to 500,000 UTF-16 code units in total. If you change a file in the import dialog, the version you approve becomes the saved original.

## Try a change

Import these two R4 files together. Use a fresh profile name and ID if your workspace already contains this definition.

**shared.fsh**

```fsh
RuleSet: Registered
* name 1..* MS
```

**clinic.fsh**

```fsh
Profile: ClinicPatient
Parent: Patient
Id: clinic-patient
* insert Registered
* birthDate 1..1 // required on admission
```

Open **ClinicPatient**, select **birthDate** and enable **Must Support**. Choose **Check FSH** in the FSH preview. The updated rule should read `* birthDate 1..1 MS // required on admission`. Compare the preview with **Original** and choose **Download ZIP**. The shared RuleSet stays in its own file.

## What the export contains

Choose **Check FSH** or **Export → All definitions · FSH**. Under **Include**, select the current profile, definitions imported together when available, or all local profiles and extensions. Include a local parent with its child so both can be compiled. Pinned package definitions stay outside the exported set.

| Result | What to expect |
| --- | --- |
| Original files | When the complete source group still matches, Niten can return it unchanged. New local definitions may appear separately in `niten-profiles.fsh`. |
| Updated originals | Niten can change or add simple cardinality and Must Support lines. It leaves shared RuleSets alone and recompiles the candidate before offering it. |
| Regenerated FSH | For other edits or a partial group, Niten can generate FSH from the differential. Layout, aliases, RuleSets and comments can change. Review the preview before using it. |

One file downloads as FSH. Multiple files download as a ZIP. **Original** downloads the saved import before edits. **Save workspace backup** keeps the imported sources, current definitions, package pins, examples, terminology and guide together. Keep that backup when handing work to another Niten user.

## Read the comparison

Niten reopens the proposed export with Maki. **Changes to your definitions** shows differences in metadata and differential rules. **Changes after inheritance** compares snapshots rebuilt separately on both sides. Select a reported element to return to it. A field shown only in a `// Unsupported` comment has no effect when compiled.

**All checked rules match** covers the comparisons Niten performed. It does not certify an IG or guarantee identical source formatting. Regenerating saved source, warnings, differences or incomplete checks require **Use this draft despite the issues** before copying or downloading the candidate. Keep SD JSON for a profile with fields that FSH cannot express.

## Compare with SUSHI output

If your team uses SUSHI, build the same source and FHIR release in your usual project. On import or export, select **Compare with SUSHI output**. Choose matching StructureDefinition JSON files with canonical URLs and differentials, typically under `fsh-generated/resources/`. You can also select a FHIR Bundle containing those resources. Include the local parents and extensions in the review. The limit is 100 files, 100 definitions and 16 MiB in total.

Niten compares those files locally. It keeps the Maki definitions in the editor and leaves your project directory untouched. The comparison describes the JSON you supplied. Rebuild it after changing the source. The editor never runs SUSHI.

## Use the matching compiler package

| Workspace | Required local package |
| --- | --- |
| R4 | `hl7.fhir.r4.core#4.0.1` |
| R5 | `hl7.fhir.r5.core#5.0.0` |
| R6 ballot 5 | `hl7.fhir.r6.core#6.0.0-ballot5` |

Niten checks `~/.fhir/packages` first. **Download and check** fetches the selected package from HL7, verifies its SHA-512 digest and saves a private copy under `~/.niten/packages/.fsh/.fhir/packages` by default. [NITEN_PACKAGE_CACHE](start.md#settings) changes the Niten package directory. The download sends no FSH text. Once cached, the package works offline.

A workspace uses one release. A profile without `fhirVersion` defaults to R4. Generated R5 and R6 FSH includes `^fhirVersion`. Set the release in your build as well.

## Scope

- Import focuses on resource profiles and extensions. Separate instances, ValueSets and CodeSystems from these sources. Import terminology as FHIR JSON. A binding can refer to a ValueSet by canonical URL.
- Maki supports a subset of FSH. Nested inserts, multiline rules and complex assignments may need simpler rules. Imports do not read a guide’s project configuration or install its dependencies. An external parent may prevent a complete check even when the editor has a package pin.
- Check [synthetic examples](agents.md#check-a-complete-workspace) for actual rule behavior, then verify the complete guide with your publication tools.

See the [browser regression](../tests/fsh_review.py) and [compiler checks](development.md#checks) for reproducible examples.
