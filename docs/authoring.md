# Authoring rules in Niten

## Find an element

Press **/** or click **Find element**. Search by name, short description or path. With several words, every word must appear in the path or description. A general search looks one layer beyond the loaded tree. Expand a branch to look deeper, or paste the full path to open that branch directly.

| If you have | Try |
| --- | --- |
| A slice from the differential | `Patient.identifier:mrn.system` |
| A rule in FSH | `identifier[mrn].system` or `telecom[work][desk].value` |
| A location in an example | `Patient.identifier[0].use` opens the common rule. A repetition number alone cannot identify a slice. |
| A recursive questionnaire | `Questionnaire.item.item.item.linkId` |

Select **Slices** to review only named slices. **Filters** combines all selected conditions. For example, select **Overrides** and **Inherited** together to find rules specified in both the current profile and a parent. Open **Rules → Rule sources** to see which profile supplied each restriction. **Required** means a minimum of at least one. **Must Support** is a separate flag. **Bindings** finds elements with a terminology binding.

After validation, select **Issues** to find rule problems and example errors or warnings that Niten can link to an element. Click the warning icon to see the finding in **Checks**. Check that panel for messages without a known location too.

Dimmed parents show where a result belongs. Only matches count. Use the arrows beside the count to review matches without leaving the filtered list. **Enter** in the search box opens the best match and clears the text. **Escape** clears the text first, then the filters. **Clear all** shows the selected element in the full tree.

Select any parent in the path above the rule. Use the back and forward arrows there to revisit elements in this profile. **Copy element ID** includes all slice names. In the tree, use **Up** and **Down** to move focus, **Right** to expand or enter a branch and **Left** to collapse or move to its parent. **Page Up**, **Page Down**, **Home** and **End** work in both the tree and **Changes**.

Long previews show plain text with line numbers. You can still search the preview with the browser, select the entire file or download it.

## Review a rule change

Open **Checks** and wait for a local result before editing a rule. After the edit, **New failure**, **Already failing** and **Now passes** compare pass/fail status for the same example. An already failing example can have additional errors. The separate base result always refers to the immediate parent.

The comparison needs two completed local checks of the same profile and unchanged examples. Incomplete checks, pending results, authoring issues and remote terminology checks do not produce an attribution. Changing the workspace, undoing or redoing an edit, or reloading clears this temporary comparison. SQLite history is unchanged.

Editing a differential invalidates imported snapshots on the edited profile and its local descendants. Export a fresh snapshot to include the current inherited rules. Export stops if a local ancestor has unresolved rule errors.

## Installed packages

1. Choose R4 and open **Explorer → Browse packages → Install package**. Enter `hl7.fhir.us.core`, click **Find versions**, select 7.0.0 and click **Install**. For a private guide, use **Local archive** directly. Local files stay on this machine.
2. Review **Missing dependencies** and install the exact versions you need. Search for `USCorePatientProfile` and expand the differential to inspect its rules. Review warnings about unavailable dependencies or terminology.
3. Enter a child name such as `RegionalPatient` and a canonical URL under your own domain. Choose **Create child**. Select `Patient.name` to see the inherited minimum. Set a stricter rule on `Patient.birthDate` and validate a synthetic example.
4. Open **Profile → View source** to inspect pinned parents. **Export → Workspace** preserves the read-only differentials, package versions and linked terminology. The definitions bundle and project FSH contain only authored profiles. When distributing these, supply the external dependencies separately.

A lookup sends the package ID to `packages2.fhir.org`. Installation retrieves the exact archive from `packages-cdn.fhir.org` and verifies its SHA-512 digest against the registry metadata. Only releases with a matching FHIR version and digest appear. Dependency requests run individually when selected. No profile data is sent.

Niten keeps direct JSON files from `package/` under `~/.niten/packages` (override with `NITEN_PACKAGE_CACHE`). It also reads unpacked JSON in the standard FHIR cache and [Canonical Manager](https://github.com/octofhir/canonical-manager-rs) defaults. For CAS-only installations, materialize the JSON first. The installer leaves existing versions intact. Limits are 32 MiB compressed, 192 MiB expanded, 25,000 entries and 16 MiB per JSON file. Installing a package does not replace a workspace or upgrade pinned profiles.

### Compare an updated guide

The comparison includes a `sliceOrder` entry when shared sibling slices or reslices change order within an explicitly ordered group. Added and removed members appear separately.

Install another version alongside the original. Choose the new version and open a profile whose canonical URL is already pinned. **Compare with workspace** lists changes by differential element and field. Expand an affected parent to compare its pinned and proposed rules. Niten simulates the incoming parent chain and reports new authoring issues in local children and descendants. Choose **Check and migrate** to run saved examples through the local engine. Review the counts of invalid or incomplete examples before confirming. A conflict in local rules, a different definition for an existing terminology URL or a broken parent link blocks migration. Only the resolved parent chain is updated. Other profiles from that guide retain their original pins.

To roll back, open **Version history** and restore the revision marked **Before** the package update. This restores the entire workspace as a new revision, including samples and terminology. Export a backup for long-term recovery. Niten requires both versions to fit in the SQLite history budget when committing the migration. Later edits can evict older revisions.

The browser supports resource constraints and extensions with differentials. It follows the parent chain, with one definition per canonical URL. Resolve conflicting versions before merging projects. Missing parents block creation. Other referenced profiles and external terminology may require separate imports. The linked terminology budget is 1 MiB. A successful local check does not establish full IG conformance.


Use synthetic examples. The local SQLite database stores your [workspace and revision history](storage.md). Back it up with **Export → Workspace**. Importing that JSON replaces the definitions, examples and terminology together. Undo restores the previous workspace.

Choose **Export → Agent input · no examples** to download the active profile URL, all profiles and terminology without the workspace sample collection. Review descriptions, embedded examples, fixed values and local codes for sensitive content before sharing the file. To inspect the root element with the [CLI](agents.md), run this command in the folder containing the executable and your export.

```sh
./niten inspect < niten-input.json
```

## Bind a local list of codes

1. Select a coded element, open **Binding**, then choose **Add binding** or **Edit binding**.
2. Open **Manage terminology → New value set**. Enter a name such as `VisitMode` and a code system URI such as `https://example.org/fhir/CodeSystem/visit-mode`.
3. Enter one code per line. The display text after the vertical bar is optional.

   ```text
   office | Office visit
   home | Home visit
   ```

4. Choose **Create**. Niten adds a ValueSet with explicit codes to the workspace and selects it in the binding editor. Choose the strength and apply the binding. Cancelling the binding keeps the new ValueSet.

You can also choose an existing workspace ValueSet or enter a canonical URL with an optional `|version`. A derived binding cannot weaken the inherited strength.

## Edit terminology

Open **Terminology** in the toolbar. Choose **New code system** to define a hierarchy or **Compose value set** to combine rules. The pencil next to an existing resource opens its editor. **New value set** remains a shortcut for pasting a short list.

1. Create a CodeSystem named `VisitCodes` with version `1.0.0`. Use the generated canonical URL or enter your own. The default uses the saved guide base if one is available.
2. Choose **Concepts**, enter `visit`, then choose **Add child code** and enter `home` with the display `Home visit`. Check the hierarchy meaning on **Details**. **Save CodeSystem** records both concepts.
3. Create a ValueSet named `VisitModes`. In **Composition**, choose **Include system** and select the VisitCodes URL. Put `1.0.0` in the separate version field. Choose **Exclude codes**, select the same system and enter `visit`.
4. **Expansion** should show just `home`. This preview uses the local Rust engine and never calls a configured remote server. It reports the total and displays at most 500 entries. It needs complete, resolvable code systems and supported rules. It never writes an expansion into the resource.
5. Review **FHIR JSON**, then choose **Save ValueSet**. Wait for **Saved in SQLite** before reloading. A save participates in undo and version history. When opened from the binding editor, a saved ValueSet becomes the selected binding candidate.

Each inclusion or exclusion can name an entire system, explicit codes, filters or another ValueSet. Multiple filters within a rule are combined with AND. Reference another ValueSet by canonical URL, optionally followed by `|version`. Check the source URL after switching a system. Changing the URL of a saved resource is disabled to keep references stable.

The editor preserves additional FHIR fields on retained entries. ValueSets carrying expansions and unsupported CodeSystem content modes such as supplements remain read-only. Editing a local copy never changes its installed package. Choose the terminology explicitly in **Package settings** to include it in exported guides. The HTML and site show concepts and composition rules separately from the raw JSON.

## Map codes and localize displays

Try the [R5 visit workspace](../examples/visit-mapping.json) in a test project. Back up your current workspace before replacing it.

1. In **Terminology**, edit **VisitCodes**. On **Concepts**, open the child code `home`. Use **Add designation** to enter a language tag and a localized display. Keep the default display for clients that do not request a language. **Resource language** describes the resource text. It does not change the editor interface.
2. Open **VisitModes → Expansion** and switch **Display language**. Explicit ValueSet concept labels take precedence over local CodeSystem labels. The codes and membership stay unchanged.
3. Choose **New concept map** or edit **VisitMapping**. Under **Mappings**, group rows by source and target system. In R4 use separate version fields and choose an equivalence. In R5 and R6 append `|version` to pin a system and choose a relationship. Add targets to the same source for one-to-many mappings. Choose **Mark unmapped** for an explicit absence of a match.
4. In **Lookup**, select a group and try `H` in French, then `X` and `Z`. They return a localized target, an explicit unmapped assertion and no entry respectively. Review negative relationships before consuming results.
5. Include the map and local systems in the guide to publish linked tables and JSON. Lookups use the selected group and local terminology only.

The editor accepts direct code mappings. Imports with conditional targets, products, ValueSet operands or group fallback rules are rejected. No reverse or chained mapping is inferred. Codes are checked against matching complete local systems when editing. External system membership is unverified.

## Import and inspect terminology

Open **Workspace → Terminology → Import JSON**. Paste or select a CodeSystem with concepts, a ValueSet with an expansion or composition, a direct ConceptMap, or a Bundle of those resources. Use the general **Import** dialog for mixed bundles containing profiles. The workspace stores one resource per type and canonical URL.

Expand a resource to preview its first five explicit codes or download the original JSON. The preview includes nested concepts and expansion entries. It does not calculate membership. References, filters and exclusions depend on the validation engine, complete code systems and locally available referenced sets. Removing a resource leaves canonical references in place.

**Terminology server** starts in local-only mode. The public R4 and R5 presets and custom servers require **Apply**. For sets unavailable locally, validation can send the code, system, ValueSet URL and version to that server. Use HTTPS for remote hosts. HTTP is available on localhost, 127.0.0.1 and [::1]. Omit credentials, query parameters and fragments. Reload to return to local-only mode. Server selection stays out of workspace backups.

## Edit a constraint

Select the target element and open **Invariants**. Add a rule or edit a local one. Supply a key, severity, message and FHIRPath expression. For example, the expression `$this <= today()` on `Patient.birthDate` checks that the date is not in the future. Requirements and XPath are optional.

For references, **Rules → Restrict types** accepts one target profile URL per line. Append a workspace profile from the selector or leave the list empty to restore inherited targets. A new reusable extension accepts comma-separated element contexts.

## Verify the dialogs

With Python Playwright and Chromium available, run `python3 tests/author.py`. It opens a fresh browser context and stubs the validation endpoint. It checks editor behavior and persistence without sending terminology requests.

## First profile

1. Open Clinical Core → New child profile while CorePatient is selected. Enter LocalPatient and verify the parent before creating it.
2. Select birthDate in Explorer. Set Minimum to 1 and leave the input. The parent permits 0..1. Use Changes to navigate to local rules. Undo and redo use the header or Cmd/Ctrl Z and Cmd/Ctrl Shift Z outside inputs.
3. Select identifier → Slicing → Add slice. Use mrn, value, system and https://example.org/mrn as the fixed URI. Set the slice range to 1..1. Expand identifier and the slice to edit descendants.
4. Use Add extension to attach PatientAlias. For a new definition choose Clinical Core → New extension, then return to the containing profile to attach it.
5. In Examples paste a JSON array with two synthetic Patient records. Include identifier and name in both. Omit birthDate from one. Validate compares each record to the immediate parent.
6. Preview FSH, SD JSON and FHIRSchema. A workspace backup retains examples and original FSH. For related definitions, export a StructureDefinition collection bundle or [review all FSH with Maki](roundtrip.md).

The desktop layout has draggable separators. Double-click a separator to reset. Smaller windows switch between Explorer, Design and Preview. Niten saves the project on the computer running the local server. Export a backup before moving to another computer. Undo history only lasts through the current page session.

## Compound slicing and reslicing

Select a repeating element such as Patient.telecom and open **Slicing → Add slice**. Start with a value discriminator on `system` fixed to `phone`. Add a second discriminator on `use` fixed to `work`. Choose **Ordered slices** if the group requires a specific order. Subsequent slices reuse the group definition. The editor checks duplicate combinations when all value discriminators have fixed scalar values.

To subdivide a repeating slice, select it and choose **Slicing → Add reslice**. For example, set a new discriminator on `value`. Child profiles cannot reopen an inherited closed group. For complex discriminators, complete the corresponding restrictions in the element inspector and verify the output against your implementation guide.

## Complex extensions

Choose **Clinical Core → New extension**, set a name and context, then check **Complex extension**. For an emergency contact on Patient, try these rows.

| Component path | Type | Min | Max |
| --- | --- | --- | --- |
| name | string | 1 | 1 |
| address.city | string | 1 | 1 |
| address.zip | string | 0 | 1 |

A dot creates a nested group. The example requires a name. An address is optional, but any address must include a city. Niten gives new groups a cardinality of 0..1 and requires a child when they occur. Each leaf has one typed value. The parent and groups forbid values. Components use open URL slicing with relative URLs. Use up to eight levels.

Select the extension root and choose **Extensions → Add components** to extend a group. Use the tree to edit an existing component. Attach the definition to the containing profile and test examples there. For the example above, a valid instance could contain this extension, substituting your own canonical URL.

```json
{
  "url": "https://example.org/fhir/StructureDefinition/emergency-contact",
  "extension": [
    {"url": "name", "valueString": "Sample"},
    {"url": "address", "extension": [{"url": "city", "valueString": "London"}]}
  ]
}
```

## Edit guide pages

Open the workspace menu → **Edit guide pages** or switch to **Pages** in the package dialog.

1. Choose **Create home page**. Give it a title and keep the reserved slug `index`.
2. Select a page and use **Add child** or **Add sibling**. The arrows move the selected branch up, down, out or in. Indenting nests it under the preceding sibling. Outdenting places it after its old parent. Deletion asks before removing the entire branch.
3. Select lines and apply a heading or list from the toolbar. **Preview page** shows the result. Each line starts a block. Use heading prefixes (`#`, `##`, `###`), bullets (`-`) and internal links. HTML and other markup are literal text.
4. Complete **Package settings**, then choose **Save settings** and wait for **Saved in SQLite**. An asterisk marks unsaved page changes. Downloading does not save them. Save before reloading the browser.
5. **Check package** reports the page count. **Download HTML** produces a single offline document with linked contents. **Download .tgz** embeds the tree and content in the ImplementationGuide. This does not run the IG Publisher.

### Link pages and export a site

Place the cursor in the body and choose **Insert link to a page or artifact**. Select a page, local profile or extension. To link a ValueSet, CodeSystem or ConceptMap, first include it in **Package settings**. Preview a page to follow links and inspect artifact details.

References use a page slug or an exact canonical URL. Changing a title updates link text. After changing a slug or canonical, update references with the picker. **Check package** blocks broken references and identifies the source page. You can still save unfinished drafts.

Choose **Download site** and extract the ZIP. Open `index.html` locally, or serve the entire extracted folder from any static host. Keep filenames together. No network, JavaScript or server runtime is required. The site includes an artifact catalog, separate FHIR JSON files and only the examples selected for this download. Review all content before sharing. The ZIP is a standalone publication, separate from the installable FHIR package.

## Build IG package

Choose **Export → Build IG package**. Enter a dotted package ID such as `org.example.clinical`, an exact version, a title and a canonical base URL. Optionally add a publisher. Select each CodeSystem and ValueSet you have permission to distribute. Review references to terminology left out of the package.

**Download .tgz** builds a draft ImplementationGuide, an index, a manifest and every local StructureDefinition with its differential and rebuilt snapshot. Existing resource URLs and versions are preserved. Resources without versions inherit the package version. The manifest lists the selected core release and pinned package dependencies. The archive excludes imported parents, unselected examples, editor state and revision history. Review authored content for sensitive data before sharing.

Try the archive via **Browse packages → Install package** in a clean cache. Use **Export → Workspace** for an editable backup. Run an independent validator before publishing, especially for [snapshot edge cases](core.md#snapshot-export).

### Save a guide project

Choose **Build IG package** in the workspace menu. Add a description and any additional package dependencies, one per line in the form `hl7.fhir.us.core#7.0.0`. Existing parent pins and the core release are included automatically. Niten checks exact pins against installed packages. When an installed package contains one matching ImplementationGuide, Niten also writes its URL and version to `ImplementationGuide.dependsOn`. If the guide cannot be identified, the manifest keeps its pin and the report explains the gap. Install a package through **Browse packages** to derive profiles from it.

**Save settings** records the metadata, exact dependency versions and selected terminology URLs in the workspace. Check for **Saved in SQLite** before closing. These settings follow undo, version history and workspace backups. The guide title becomes the workspace label. Download actions use the current form without changing saved settings.

**Download HTML** creates a standalone reference with a contents list, dependencies, local rules, effective cardinalities and expandable FHIR JSON. It includes only explicitly selected examples. The file opens offline without scripts or external assets.

### Check and include examples

1. Save synthetic examples on a local resource profile. Open **Build IG package** and expand **Review JSON** to inspect the exact source. Niten does not remove identifying information.
2. Select only the examples you want in this download. The selection starts empty each time you open the dialog and stays out of saved guide settings.
3. Click **Check package**. Compare **In project** with **In archive**. Niten builds the actual archive, reopens it in memory and replays the selected examples. The replay uses only the archived resources, the built-in FHIR release and resources found in exact packages listed in the manifest. Editing the form clears the report.
4. Download HTML, a site ZIP or a .tgz. Each download repeats validation. The HTML includes selected examples as JSON. The archive keeps them under `package/example/` with a separate index. Niten adds stable IDs to copies of resources that have none. The originals remain unchanged.

### Resolve a missing binding

Try [DeviceReading](../examples/device-reading.json) in a test workspace. Select Example 1 and leave terminology unchecked. Click **Check package**. This example passes in the project. The archive cannot check `Observation.code` because its required ValueSet is missing.

1. If you have redistribution rights, choose **Include ValueSet**. The check repeats and identifies the CodeSystem used by both the inclusion and exclusion rules.
2. Choose **Include CodeSystem**. The example now passes in both columns. Alternatively, use **Review dependencies** to declare an installed package supplying the exact resources.
3. For a rule that needs correction, choose **Save & open rule**. This saves the guide settings, clears temporary example selections and opens the affected profile element. **Exclude** removes one example from the download and rechecks it without changing the project.

An invalid example in either column blocks the archive. Incomplete project validation also blocks export. If the project passes but a dependency or membership check is unavailable from the archive, review the warning before choosing **Download draft .tgz**. A direct download also shows this warning. **Archive contents and dependencies** lists definitions, versions and the archive fingerprint. If the archive or verification changes between review and download, run the check again.

The offline check covers package structure, declared pins, guide links, differential references, supported terminology relationships and selected examples. It cannot certify publication readiness. See the [separate Publisher checks](publisher.md) for a synthetic R4 comparison.
