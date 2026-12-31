# Replay a guide with a separate Publisher

Use **Check package** in Niten for everyday review. For an independent check of a synthetic R4 export, the optional [verification script](../scripts/verify-publisher.py) rebuilds the resources in a fresh project. Nothing is installed into Niten. This test uses Python 3.12+ and an explicitly chosen local tool. The editor never launches either Publisher.

## Try a reference case

1. Import [DeviceReading](../examples/device-reading.json) into a disposable R4 workspace. Choose **Export → Build IG package**.
2. Set the package ID to `org.example.readings`, version to `0.1.0`, title to `Synthetic readings`, canonical base to `https://example.org/niten` and publisher to `Example`. Include both terminology resources and only Example 1.
3. Download the `.tgz`. Run either command below from the Niten checkout with the path to your downloaded file. Use trusted local test data, executables, templates and package caches. Reports and standard error can contain example data and file paths.

### OctoFHIR IG Publisher

Use a local [igpub](https://github.com/octofhir/ig-publisher) build for a fast second pass. Its Rust checks share components with Niten. The sample needs `hl7.fhir.r4.core#4.0.1/package/package.json` and the rest of the unpacked core package under the supplied cache directory.

```sh
python3 scripts/verify-publisher.py org.example.readings-0.1.0.tgz \
  --cache "$HOME/.fhir/packages" --igpub /path/to/igpub > native.json
```

### HL7 reference

Use [HL7 IG Publisher 3.0.12](https://github.com/HL7/fhir-ig-publisher/releases/tag/3.0.12) for an independent implementation. The script verifies the JAR's SHA-256 digest. Supply Java on your PATH and the following unpacked packages in addition to R4 core. The runner checks the package names and versions. Obtain the template from a trusted source because Java runs its build tasks.

```text
fhir2.base.template#1.1.1
hl7.fhir.pubpack#0.2.14
hl7.fhir.r5.core#5.0.0
hl7.fhir.uv.extensions.r4#5.4.1
hl7.fhir.uv.tools.r4#1.3.1
hl7.fhir.xver-extensions#0.1.0
hl7.terminology.r4#7.6.0
```

```sh
python3 scripts/verify-publisher.py org.example.readings-0.1.0.tgz \
  --cache "$HOME/.fhir/packages" --jar /path/to/publisher.jar > reference.json
```

Java runs with `-generation-off -tx n/a -no-sushi -no-network` and an OS network restriction. On macOS this needs `sandbox-exec`. On Linux this needs `unshare` with user and network namespace support. The script stops if isolation fails. Publisher may log blocked registry lookups and a blocked [usage statistics submission](https://github.com/HL7/fhir-ig-publisher/blob/3.0.12/org.hl7.fhir.publisher.core/src/main/java/org/hl7/fhir/igtools/publisher/PublisherGenerator.java#L447-L453).

## Read the result

| Exit | Meaning |
| --- | --- |
| 0 | The build completed with zero reported errors and broken links. Review warnings and hints. |
| 1 | The build completed with findings that need attention. Inspect `issues`, `qa` and `resources`. |
| 2 | Verification could not finish. Check the JSON error and Publisher log on standard error. |

Compare the same resource in both reports. For example, in a test copy missing the required code, look for `Observation/example-1`, path `Observation.code`, file `package/example/Observation-example-1.json`. The report includes the example’s declared profile URL. The runner refines a parent path when the message identifies a missing child or a required slice. Build-wide messages may have no associated file. The runner checks QA even when Java exits successfully and requires every input resource to appear in the [Publisher validation summary](https://github.com/HL7/fhir-ig-publisher/blob/3.0.12/org.hl7.fhir.publisher.core/src/main/java/org/hl7/fhir/igtools/publisher/PublisherGenerator.java#L749-L754).

The runner copies only pinned tool packages and exact dependencies declared in the guide and manifest into a temporary home. It requires those packages in your cache and makes no downloads. It stages resource and example JSON verbatim, sets local resource paths in the temporary guide, and supplies a suppression file with zero rules. The original archive stays unchanged. Page sources are absent from the archive, so a page tree is omitted and flagged by `pagesOmitted`. This check covers R4 JSON resources. Site links, full terminology validation, publication readiness and R5 or R6 builds remain outside its scope.

Run `python3 tests/test_publisher.py` to test the adapter without either Publisher.
