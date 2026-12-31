# Start Niten locally

[Choose macOS, Windows or Linux](https://octofhir.github.io/niten/#start) and sign in to GitHub to download a temporary build. If a link has expired, check [successful builds](https://github.com/octofhir/niten/actions/workflows/binary.yml?query=branch%3Amain+is%3Asuccess) for newer files under **Artifacts**. You can also [try the browser demo](https://octofhir.github.io/niten/) without signing in.

## Opening a preview

Use the file for your computer. Niten contains the editor, Rust API, SQLite and OctoFHIR Maki. Your usual browser displays the editor. The first exercise needs no network access or FHIR registry account.

- **macOS with Apple silicon**. Check **About This Mac** for an Apple M-series chip. Unzip **Niten-macOS-Apple-Silicon.zip**, move **Niten** to Applications and open it. The Niten icon in the menu bar offers **Open Niten**, **Copy editor address** and **Quit Niten**. Intel Macs need a native build from source.
- **Windows x64**. Save **niten.exe** somewhere you can keep it, then double-click it. Minimize the small Niten window to keep working. Use **Open Niten** to return or **Copy address** to paste the address into another browser. Closing the launch window stops the editor.
- **Ubuntu 24.04 x64**. Install **Niten-Linux-amd64.deb** using the software installer. It sets up the Niten menu entry, Zenity window and browser opener. Start Niten from Applications. Leave its window open while you work. For a portable copy on a compatible Linux machine, extract **niten-linux-x64.tar.gz** and [run the executable](#run-the-executable). The portable binary needs glibc 2.39 or newer, libgcc and libdbus-1. Use the displayed address if the desktop has no default browser.

The Mac preview is ad hoc signed without Developer ID or notarization. The Windows preview has no publisher signature. A device policy may block either. Use only a build you trust and check with your administrator if blocked. Leave device protections enabled.

**No browser tab?** Choose **Open Niten** or open the address shown by the app. It starts with `http://127.0.0.1:` and works only on this computer. Check an existing Niten window before starting another copy. If the usual address is busy, Niten selects a free port. The address can change on restart, so use the app to reopen your project. Browser preferences and unsaved recovery drafts are specific to the address.

**Ready to quit?** Wait for **Saved in SQLite** in any tabs with edits. If you see **Review saving**, resolve it or export a workspace backup first. Choose **Quit Niten**. Closing only a browser tab keeps Niten running. Replacing an executable or removing the application leaves local projects in your home folder.

## Your first session

The welcome strip appears above the tabs in a new workspace. You can dismiss it and use the book icon beside the tabs to open **Getting started** later. A saved project or folder opens directly.

| What you want to do | Where to start |
| --- | --- |
| Learn how a rule affects an example | **Try a rule** runs a local exercise without saving anything. |
| Start your own profile | **Create a profile** starts with one base resource in an untouched workspace. In an existing project, it adds a profile and keeps your other definitions. |
| Review an IG on your computer | **Open a guide** lets you inspect the folder before opening a separate draft. |
| Use an existing file | **Import files** opens the [FSH and JSON importer](roundtrip.md). A workspace JSON replaces the project after confirmation. |

### Try a rule

Choose **use** under **Patient → identifier** and set **Minimum** to **1**. Expand each example in **Checks** to inspect its JSON. Example 1 has an identifier without a use value, so it now fails. Example 2 was deliberately empty and already failed. **Undo rule change** checks both examples again.

The exercise uses synthetic data for the selected release and needs no package download. **Open field in editor** takes you to the same field in an untouched starter project. From a saved project, **Back to editor** leaves your selection intact. Normal edits in the editor are saved locally.

### Start your own profile

Choose your FHIR release in the top bar. In **Create a profile**, try a name such as **Clinic Observation**. Check the suggested FHIR name, choose **Observation** as the base resource and enter your canonical URL. For practice, leave the URL empty to use an example.org address. Select **Create**.

Press **/** and search for a field such as `status`. **Rules** shows its cardinality and flags. Choose **Validate → Add examples** to enter synthetic resources as a JSON array. **Export → Workspace** saves a backup.

## Run the executable

In a terminal, open the folder containing the executable and run `./niten` on macOS or Linux, or `.\niten.exe` in Windows PowerShell. Keep the terminal open. If the browser stays closed, open the printed URL. Closing a browser tab leaves Niten running. Wait for **Saved in SQLite** and press **Ctrl+C** in the terminal to stop.

Run `./niten describe` to list the agent tools or `./niten mcp` to serve them over standard input and output. Both commands leave the editor closed and work on the JSON you supply. On macOS the app contains the same executable at `Niten.app/Contents/Helpers/niten`.

The [workspace and history](storage.md) live outside the executable. Replacing the binary leaves them in place. All tabs on the same server share the same project for each release. Use synthetic data and keep a workspace backup.

The starter project works offline. For FSH, choose **Download and check** if Niten asks for [FHIR definitions](roundtrip.md#use-the-matching-compiler-package). The package is cached per release. Your FSH stays on this computer.

If a package is already installed, choose **Check again locally** in the FSH dialog. **Working offline?** shows the exact package and version to request. If the editor reports a storage problem, choose **Review saving** before closing the tab. To reconnect a folder after restarting Niten, choose the same folder again.

## Settings

Run `./niten --help` to see the options. For example, `./niten --port 4747 --no-open` starts a server at [127.0.0.1:4747](http://127.0.0.1:4747/) without opening a tab.

| Option or environment variable | Effect |
| --- | --- |
| `--project FOLDER` | Start with a [read-only review of an IG folder](roundtrip.md#open-an-ig-folder). Open the printed URL including `?open=ig` if using `--no-open`. |
| `--port NUMBER` or `PORT` | Require this exact loopback port. With neither option set, Niten tries 4638 and falls back to a free port. |
| `--desktop` | Show a launch window on Windows or Linux. On Linux this requires Zenity. |
| `--no-open` or `NITEN_NO_OPEN=1` | Print the URL without launching a browser. |
| `--version` | Print the version and exit. |
| `NITEN_DB` | Choose a different SQLite file. Also use a different port to isolate browser drafts. |
| `NITEN_PACKAGE_CACHE` | Choose the package directory. It defaults to `~/.niten/packages`. Downloaded FSH core packages live under `.fsh` there. |

If a requested port is busy, stop the previous session or remove the explicit port setting. A new port alone still uses the same database.

## Build from a checkout

Install Node.js 24 with npm, Rust 1.98 or newer with Cargo, and a native compiler and linker. The first build downloads dependencies and can take several minutes. Run these commands in the repository root.

```sh
npm ci
npm run build
cargo build --manifest-path engine/Cargo.toml --locked --features standalone --bin niten --release
./engine/target/release/niten
```

On Windows, run `.\engine\target\release\niten.exe` in the last step. If you set `CARGO_TARGET_DIR`, look under its `release` directory instead.

After `npm ci`, the shortcut `npm run binary` runs both build steps. The Rust build embeds the compiled interface from `dist/`. Rebuild the interface before rebuilding the executable after UI changes. For a local development session after `npm ci`, use `npm run dev` to rebuild the interface and run the debug binary. [Development and tests](development.md)

## Build a local app

On a Mac with Xcode command line tools, build the release executable above. From the repository root, choose a destination for **Niten.app**.

```sh
bash scripts/build-mac.sh engine/target/release/niten "$HOME/Desktop"
```

The script refuses to overwrite an existing app. It creates an ad hoc signed local build for this Mac, without Developer ID signing or notarization. Rebuild the app when you update the binary.

Open **Niten.app** in Finder. Use the Niten menu bar icon to choose **Open Niten** or **Quit Niten**. The app uses the same [workspace](storage.md) as the terminal command.
