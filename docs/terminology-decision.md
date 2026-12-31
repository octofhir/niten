# Offline terminology in Niten

**Decision on 31 December 2026.** Keep the storage-independent `term-squid-core` library for finite ValueSet composition. Use [281db7a](https://github.com/octofhir/term-squid/commit/281db7ab963e415e8ed7302562b9aaccc27eb4e5) with UCUM 0.9.5. Keep remote fallback optional in the editor. [Revision comparisons](comparison.md) always use the local catalogues.

## What the editor actually uses

The [worker](../engine/src/main.rs) connects one [catalogue](../engine/src/terms.rs) to FHIRSchema required bindings and FHIRPath `memberOf()`. Niten selects the release, overlays workspace terminology, checks pinned versions and handles supplied expansions. For finite compositions it uses `Canonical`, `Compose`, `PreparedSystem` and `Snapshot::expand`. The preview returns a total and up to 500 members. It always runs offline.

The [core manifest](https://github.com/octofhir/term-squid/blob/281db7ab963e415e8ed7302562b9aaccc27eb4e5/crates/core/Cargo.toml) has five direct dependencies. Niten needs neither PostgreSQL nor a running Term Squid server. Niten owns the [remote client](../engine/src/remote.rs) and [direct ConceptMap translation](../src/entities/terminology/model/conceptMap.ts). Installing the core crate alone does not enable a clinical terminology database.

| Embedded catalogue | ValueSets with compose | Complete CodeSystems | Sets including a whole local system | Sets with an expansion |
| --- | ---: | ---: | ---: | ---: |
| [R4](../engine/src/r4-terms.json) | 223 | 214 | 211 | 0 |
| [R5](../engine/src/r5-terms.json) | 258 | 233 | 232 | 0 |
| [R6 ballot 5](../engine/src/r6-terms.json) | 214 | 192 | 190 | 0 |

These counts describe JSON structure. A whole-system include names a complete local CodeSystem by URL and has no concepts, filters or imported sets in that clause. Each ValueSet counts once even when it has several clauses. The counts do not establish that every reference or filter resolves. A static table would need a generation step and a way to recompute affected sets when authors edit systems or replace projections.

## Why keep the evaluator

The [R4 composition rules](https://hl7.org/fhir/R4/valueset.html) combine include clauses by union, intersect criteria within a clause and remove excluded members. Recursive imports and system versions affect the answer. [Required bindings](https://hl7.org/fhir/R4/terminologies.html) on a CodeableConcept accept a matching coding among alternatives, with each repeated element checked separately. [FHIRPath memberOf](https://hl7.org/fhir/R4/fhirpath.html) distinguishes an unresolved set from a negative answer. [Paged expansions](https://hl7.org/fhir/R4/valueset-operation-expand.html) may contain only part of a set. Missing evidence must remain visible as an incomplete check.

The [changes since 24f9888](https://github.com/octofhir/term-squid/compare/24f98880d4048537e6f9db4e341260f108f6361e...281db7ab963e415e8ed7302562b9aaccc27eb4e5) affect the owned snapshots Niten constructs. They check source identity and lifecycle metadata, handle typed Coding filters and flag aliases, and apply aggregate input limits before expansion. The [bounded evaluator](https://github.com/octofhir/term-squid/blob/281db7ab963e415e8ed7302562b9aaccc27eb4e5/crates/core/src/lib.rs) allows up to 128 resources, 100,000 source concepts, 100,000 output concepts and 32 levels of ValueSet imports. The 500-row UI preview limit does not reduce this evaluation work.

## Alternatives considered

| Option | What it covers | Decision |
| --- | --- | --- |
| FHIRSchema 0.4.5 alone | Its [in-memory service](https://docs.rs/crate/octofhir-fhirschema/0.4.5/source/src/terminology.rs) accepts individual codes. | Useful for fixtures. Niten would still need to evaluate the user's compositions and provide the same semantics to FHIRPath. |
| FHIR Model 0.1.20 or a standalone server | The [default provider](https://docs.rs/crate/octofhir-fhir-model/0.1.20/source/src/terminology.rs) wraps HTTP and caching. A service can supply terminology absent from a project. | Keep an explicit fallback. Requiring a service adds setup or network access, and a remote server may lack unpublished workspace definitions. |
| [kiln-fhir](https://docs.rs/kiln-fhir/0.1.4/kiln/terminology/index.html) | Local composition and lookup, per-context expansion and [unknown membership with a reason](https://docs.rs/kiln-fhir/0.1.4/kiln/terminology/enum.Membership.html). | A useful comparison target. Replacing the catalogue would require a context adapter and parity tests. [Registry metadata](https://crates.io/crates/kiln-fhir/0.1.4) lists AGPL-3.0-or-later. |
| [fhir-terminology](https://docs.rs/fhir-terminology/0.24.0/fhir_terminology/) | Versioned operations across providers and a composition layer. | Consider if provider-backed clinical data becomes a product requirement. [Registry metadata](https://crates.io/crates/fhir-terminology/0.24.0) lists BUSL-1.1. |

The comparison uses source and published interfaces. It includes no performance ranking, compatibility certification or legal assessment of the alternatives.

## Upgrade path and remaining limits

1. The former exact UCUM 0.9.3 pin blocked [FHIRPath 0.5.19](https://docs.rs/crate/octofhir-fhirpath/0.5.19/source/Cargo.toml). Updating the core and standalone consumer to 0.9.5 passed 93 core tests and the independent consumer check. Niten now resolves a single UCUM version. Keep the Git pin until a published core passes the same fixtures.
2. Keep release-specific fixtures. The catalogue changes by release, while the library entry point is `prepare_for_r4`. R5 and R6 filter parity needs separate evidence. Unsupported policies such as `lockedDate` should surface the reason and canonical in diagnostics. A finite explicit list without a local system can answer some membership questions even when full preview is unavailable.
3. Separate ValueSet version from Coding version. [R4 validation](https://hl7.org/fhir/R4/valueset-operation-validate-code.html) distinguishes `valueSetVersion` and `systemVersion`. The current model's `validate_code_vs` accepts a display as its last argument. It has no separate coding-version input. Test differing Coding versions end to end before claiming version fidelity.
4. Extend [worker tests](../engine/tests/protocol.rs) with imported-set intersections, versioned exclusions, abstract and inactive members, case-insensitive codes, cyclic imports, filtered pages and aggregate limits. Compare preview, required binding and invariant results on the same synthetic resources. Keep the existing offline, partial expansion, version mismatch and remote transport cases.
