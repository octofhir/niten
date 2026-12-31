import Cocoa

// The launcher owns exactly one loopback server. Reopening the app reuses it.
final class Launcher: NSObject, NSApplicationDelegate {
    private let server = Process()
    private let headless = ProcessInfo.processInfo.environment["NITEN_NO_OPEN"] == "1"
    private var item: NSStatusItem?
    private var signals: [DispatchSourceSignal] = []
    private var editor: URL?
    private var output = ""
    private var stopping = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !headless {
            let main = NSMenu()
            main.addItem(withTitle: "Niten", action: nil, keyEquivalent: "").submenu = menu()
            NSApp.mainMenu = main
            item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            let icon = NSApp.applicationIconImage.copy() as! NSImage
            icon.size = NSSize(width: 18, height: 18)
            item?.button?.image = icon
            item?.button?.toolTip = "Starting Niten…"
            item?.menu = menu()
        }
        let env = ProcessInfo.processInfo.environment
        guard let port = UInt16(env["PORT"] ?? "4638"), port != 0 else {
            return fail("Choose a port between 1 and 65535.")
        }
        let helpers = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers")
        server.executableURL = helpers.appendingPathComponent("niten")
        server.arguments = ["--no-open"]
        let pipe = Pipe()
        server.standardOutput = pipe
        server.standardError = pipe
        do {
            try server.run()
        } catch {
            return fail(error.localizedDescription)
        }
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { NSApp.terminate(nil) }
            source.resume()
            signals.append(source)
        }
        let stream = pipe.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async {
            while true {
                let bytes = stream.availableData
                if bytes.isEmpty { break }
                DispatchQueue.main.async { self.receive(bytes) }
            }
            DispatchQueue.main.async {
                if self.stopping { return }
                if self.output.contains("EADDRINUSE") {
                    self.fail("Port \(port) is in use. Close the other server and reopen Niten.")
                } else {
                    self.fail("The local server stopped.\n\n" + self.output)
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
            if !self.stopping && self.editor == nil {
                self.fail("The local server did not start in 30 seconds.\n\n" + self.output)
            }
        }
    }

    private func receive(_ bytes: Data) {
        guard !stopping && editor == nil else { return }
        output = String((output + String(decoding: bytes, as: UTF8.self)).suffix(4096))
        // The helper may have picked a free port. Only accept a complete
        // readiness line for a numeric IPv4 loopback URL from our own pipe.
        let prefix = "Niten ready at http://127.0.0.1:"
        guard let line = output.components(separatedBy: "\n").dropLast().first(where: { $0.hasPrefix(prefix) }),
              let port = UInt16(line.dropFirst(prefix.count).dropLast()), port != 0,
              line == "\(prefix)\(port)/",
              let url = URL(string: "http://127.0.0.1:\(port)/") else { return }
        editor = url
        item?.button?.toolTip = "Niten · \(url.absoluteString)"
        if headless {
            FileHandle.standardOutput.write(Data(output.utf8))
        } else {
            openEditor()
        }
    }

    private func menu() -> NSMenu {
        let menu = NSMenu()
        menu.addItem(withTitle: "Open Niten", action: #selector(openEditor), keyEquivalent: "o").target = self
        menu.addItem(withTitle: "Copy editor address", action: #selector(copyAddress), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Niten", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        return menu
    }

    @objc private func copyAddress() {
        guard let url = editor else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
    }

    @objc private func openEditor() {
        guard let url = editor, !headless else { return }
        if !NSWorkspace.shared.open(url) {
            let alert = NSAlert()
            alert.messageText = "Open Niten in your browser"
            alert.informativeText = url.absoluteString
            alert.runModal()
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        openEditor()
        return true
    }

    private func fail(_ message: String) {
        stopping = true
        if headless {
            FileHandle.standardError.write(Data((message + "\n").utf8))
            stopServer()
            exit(1)
        }
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Niten could not run"
        alert.informativeText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func stopServer() {
        if server.isRunning {
            server.terminate()
            server.waitUntilExit()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        stopServer()
    }
}

let app = NSApplication.shared
let launcher = Launcher()
app.delegate = launcher
app.setActivationPolicy(ProcessInfo.processInfo.environment["NITEN_NO_OPEN"] == "1" ? .accessory : .regular)
app.run()
