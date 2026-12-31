# Saving and restoring work in Niten

Niten keeps one workspace per local database. Browsers using the same project and release share that workspace. The Rust editor opens the existing Niten SQLite database and preserves earlier revision numbers. The database can contain profiles, original FSH, guide pages, terminology and saved examples. Use synthetic data. There is no built-in encryption, user authentication or cloud backup.

## How to save

Apply a dialog or finish editing a field. Niten immediately attempts a browser checkpoint and groups nearby edits into one SQLite write. Wait for **Saved in SQLite** before closing. Unsubmitted dialogs, the selected panel and the external terminology server preference are outside the saved project.

- **Local workspace** means the starter project has no committed edits yet.
- **Saving…** means the browser is waiting for the local server.
- **Browser only** means SQLite could not confirm the write. Open version history and choose **Retry save**, or export this tab as JSON.
- **Save failed** means browser storage could not protect the current draft either. Export immediately before refreshing.

On first load with an empty database, Niten copies the existing browser workspace into SQLite. Return to the same browser, address and port used before the upgrade to access that browser's old data. If the database already has a different project, review the conflict before choosing a copy.

## Compare revisions

With at least two saved versions, choose [Compare revisions](comparison.md) in history to review a profile and replay examples without restoring either version.

## Recover a revision

Open **Clinical Core → Version history** or click the save indicator. Choose **Restore** next to a revision. This creates a new current revision. Older revisions are pruned once the history would exceed 50 snapshots or 32 MiB of UTF-8 workspace JSON. SQLite pages and journal files add overhead. Undo and redo work within one tab until the page reloads.

If two tabs edit the same revision, only the first save succeeds. The other tab shows **Resolve conflict**. Export its draft before choosing a version. **Open latest saved version** loads the current database state. **Save this tab as a new version** makes this tab current after confirmation. A change arriving during review blocks that save again. There is no automatic merge.

A pending draft can be recovered after a reload in the same tab. Drafts left by other tabs on this origin are also available for download in version history while browser storage survives. Use **Export → Workspace** to keep a separate backup on a different disk. A backup includes the imported FSH files, current definitions, package pins, guide, examples and terminology. Importing it replaces the whole workspace.

## Folder drafts

**Draft saved** confirms a SQLite revision for the open IG. It does not change any files in the guide. Niten appends `.ig-<hash>.sqlite` to the release database path. The hash identifies the resolved folder location. Moving a folder starts a separate history. Reopen the original path to access its existing draft, or export a workspace backup before moving. Browser recovery keys are also scoped to the release and folder.

After restarting Niten, choose the folder again. **Close folder** returns to the regular workspace. Local revisions and a fingerprint of the original inputs protect against stale saves. After an external edit, or if the app was closed between a file save and a draft checkpoint, [review the current files](roundtrip.md#open-an-ig-folder) before replacing a draft.

## Separate projects

Set `NITEN_DB` before starting the server to choose another database. Use a different browser origin for each database to keep recovery drafts separate. For example, start a sandbox on its own port.

```sh
NITEN_DB="$HOME/.niten/sandbox.sqlite" ./niten --port 4640
```

The default R4 file is `~/.niten/workspace.sqlite`. R5 and R6 append `.r5.sqlite` and `.r6.sqlite` to this path or to the configured database path. Each has its own history and browser recovery keys. Keep it outside served directories. Use JSON export to move a live project. Copying just the main file while SQLite is open can miss recent writes still in its WAL. The CLI and MCP operate on the JSON supplied by the caller and never read this database.
