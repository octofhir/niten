# Start Niten locally

## Open Niten.app on your Mac

Double-click **Niten.app** in Finder. Niten starts a server on your Mac and opens the editor in your default browser. The app includes Node.js, the editor, Rust workers with Maki and the optional SUSHI compatibility check. You can move it to a different folder on this Mac and run it without a terminal or the source checkout.

Choose **Open Niten** from the Niten menu bar icon to return to the editor. Closing a browser tab leaves the server running. Wait for the save indicator, then choose **Quit Niten** to stop the server. If port 4638 is busy, stop your earlier Niten session before trying again.

The app uses the same local [workspace and history](storage.md) as the source launcher. Your data lives outside the app. Use synthetic data. For FSH, choose **Download and check** if Niten asks for [FHIR definitions](roundtrip.md#use-the-matching-compiler-package). The download happens once per release. Maki compiles your files locally.

### Build a local app

On the target Mac, use Xcode's command line tools and a self-contained Node.js 24 distribution with its license file. From a checkout with the source prerequisites below, run the following commands.

```sh
npm ci
cargo build --manifest-path engine/Cargo.toml --locked -j2
npm run build
node scripts/build-mac.mjs
```

The default output is `.evidence/mac/Niten.app`. Pass an output directory such as `node scripts/build-mac.mjs "$HOME/Desktop"` to place it elsewhere. The builder refuses to overwrite an existing app. Rebuild after source changes. This is a local ad hoc signed build for the current Mac. It has no Developer ID signature, notarization or automatic updates.

## Start from a checkout

Use **Node.js 24 with npm** and **Rust 1.98 or newer with Cargo**. A source build also needs a native linker. Install these tools yourself if needed. [Node.js downloads](https://nodejs.org/en/download) · [Rust installation](https://www.rust-lang.org/tools/install)

Choose one way to start from a trusted checkout.

| Platform | Start |
| --- | --- |
| Any terminal | Run `npm start` in the directory containing `package.json`. |
| macOS | Double-click **Start Niten.command** in Finder. If your checkout lost its executable permissions, run `sh "Start Niten.command"` in Terminal. |
| Windows | Double-click **Start Niten.cmd** in Explorer. |
| Linux | Run `npm start` or `sh "Start Niten.command"` in a terminal. |

The first launch downloads locked dependencies and builds the Rust workers. Allow several minutes and at least 4 GiB of free disk space for the Rust build. The launcher prints the local URL and opens [127.0.0.1:4638](http://127.0.0.1:4638/) in your default browser when the server is ready. Leave the terminal running. Press **Ctrl+C** there to stop Niten.

Use synthetic examples. The server stores the [workspace and history](storage.md) on your computer. Multiple tabs connected to the same server share that data.

## What the launcher does

- It checks the selected loopback port, then compares installed npm package versions and metadata with `package-lock.json`. A missing or stale installation triggers `npm ci`, which replaces the managed `node_modules` directory. Keep personal files outside this directory.
- It checks the worker executables and tracks the Rust manifest, lockfile, source and embedded catalogues. If necessary it runs `cargo build --locked -j2`. It recognizes existing manual builds by their timestamps. Use `npm run dev` to start the server directly when testing a custom build.
- It leaves system software, dependency pins and workspace data alone. Starting an already prepared checkout does not require a package download. FSH import also needs the [core package for your release](roundtrip.md#use-the-matching-compiler-package).

## Settings

Set environment variables before launching. For example, use `NITEN_NO_OPEN=1 PORT=4747 npm start` on macOS or Linux. In PowerShell set `$env:NITEN_NO_OPEN = '1'` and `$env:PORT = '4747'` on separate lines, then run `npm start`.

| Variable | Effect |
| --- | --- |
| `NITEN_NO_OPEN=1` | Print the URL without opening a browser. CI and Node test processes also skip the browser. |
| `PORT` | Choose a loopback port. The default is 4638. |
| `NITEN_DB` | Select a different SQLite file. Use a new file and an unused port to isolate browser storage as well. |
| `NITEN_PACKAGE_CACHE` | Select the package directory. Niten keeps downloaded FSH core packages under its `.fsh` subdirectory. |
| `CARGO_TARGET_DIR` | Place worker builds under the specified directory. |
| `NITEN_ENGINE`, `NITEN_PACKAGES`, `NITEN_DIFF`, `NITEN_FSH` | Use existing executables for the specified workers. Relative paths start at the repository root. The macOS app always uses the bundled workers. |

## If startup fails

| Symptom | What to check |
| --- | --- |
| Port in use | Stop your previous Niten process or set `PORT` to a free port. The launcher never stops another process. |
| Missing command | Try `node --version`, `npm --version` and `cargo --version` in the same terminal. Finder can have a different PATH. Run `npm start` in a terminal with your usual environment. |
| Install or build failed | Read the first error above the launcher message. Check available space, connectivity, Rust and your system build tools. A locked build needs matching manifest and lock files. |
| Linked or unmanaged dependencies | Preserve the existing directory by moving it aside, or use a separate checkout. |
| Browser did not open | Copy the printed local URL into your browser. On Linux, automatic opening uses `xdg-open`. |
