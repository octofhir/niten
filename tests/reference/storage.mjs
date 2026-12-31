import { validateSources } from '../../src/entities/fsh/index.ts'
import { validGuide } from '../../src/entities/guide/index.ts'
import { validDependencies } from '../../src/entities/package/index.ts'
import { DatabaseSync } from 'node:sqlite'
import { closeSync, chmodSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const applicationId = 0x4e49544e // NITN
const maxBytes = 32 * 1024 * 1024
const maxRevisions = 50

function problem(code, message, fields = {}) {
  return Object.assign(new Error(message), { code, ...fields })
}

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

// Version zero is an empty file. Never claim a database owned by another app.
function migrate(db) {
  transaction(db, () => {
    const { application_id: id } = db.prepare('PRAGMA application_id').get()
    const { user_version: version } = db.prepare('PRAGMA user_version').get()
    const objects = db.prepare("SELECT name, type FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all()
    if (!id && !version && !objects.length) {
      db.exec(`
        CREATE TABLE revisions (
          revision INTEGER PRIMARY KEY CHECK (revision > 0),
          updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
          workspace TEXT NOT NULL CHECK (json_valid(workspace)),
          profiles INTEGER GENERATED ALWAYS AS (json_array_length(workspace, '$.profiles'))
            STORED NOT NULL CHECK (profiles > 0),
          bytes INTEGER GENERATED ALWAYS AS (length(CAST(workspace AS BLOB)))
            STORED NOT NULL CHECK (bytes BETWEEN 1 AND ${maxBytes})
        ) STRICT;
        PRAGMA application_id = ${applicationId};
        PRAGMA user_version = 1;
      `)
      return
    }
    if (
      id !== applicationId ||
      version !== 1 ||
      objects.length !== 1 ||
      objects[0].name !== 'revisions' ||
      objects[0].type !== 'table'
    ) {
      throw problem('unsupported_schema', 'Unrecognized Niten database or unsupported schema version.')
    }
  })
}

function checkFile(path, protect = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) {
    throw problem('unsafe_file', 'The database and its sidecars must be regular, privately owned files.')
  }
  // Closing a second descriptor to an active SQLite file can drop process-wide
  // POSIX locks. Change permissions by path, and only on verified store files.
  if (protect && (stat.mode & 0o777) !== 0o600) chmodSync(path, 0o600)
  return true
}

function validWorkspace(value) {
  try { validateSources(value?.fshSources) } catch { return false }
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
  return (
    object(value) &&
    value.niten === 1 &&
    Object.keys(value).every((k) =>
      ['niten', 'profiles', 'samples', 'terminology', 'dependencies', 'guide', 'fshSources'].includes(k)
    ) &&
    Array.isArray(value.profiles) &&
    value.profiles.length > 0 &&
    validGuide(value.guide) &&
    validDependencies(value.profiles, value.dependencies) &&
    value.profiles.every((p) => p?.resourceType === 'StructureDefinition') &&
    object(value.samples) &&
    Object.values(value.samples).every(Array.isArray) &&
    Array.isArray(value.terminology) &&
    value.terminology.every((t) => ['ValueSet', 'CodeSystem', 'ConceptMap'].includes(t?.resourceType))
  )
}

function decode(row) {
  if (!row) return { revision: 0, workspace: null, updatedAt: 0 }
  const workspace = JSON.parse(row.workspace)
  if (!validWorkspace(workspace)) throw problem('invalid_store', 'Invalid stored workspace.')
  return { revision: row.revision, workspace, updatedAt: row.updatedAt }
}

function commands(db) {
  const projection = 'SELECT revision, updated_at AS updatedAt, workspace FROM revisions'
  const latest = db.prepare(projection + ' ORDER BY revision DESC LIMIT 1')
  const byRevision = db.prepare(projection + ' WHERE revision = ?')
  const summaries = db.prepare(
    `SELECT revision, updated_at AS updatedAt, profiles, bytes,
        json_extract(workspace,'$.dependencies') AS pins
      FROM revisions ORDER BY revision DESC`
  )
  const insert = db.prepare('INSERT INTO revisions (revision, updated_at, workspace) VALUES (?, ?, ?)')
  // Reserve room for the incoming snapshot before inserting it. If insertion
  // fails, rollback also restores every row removed by this statement.
  const prune = db.prepare(`
    DELETE FROM revisions WHERE revision <= (
      SELECT max(revision) FROM (
        SELECT revision, row_number() OVER recent AS pos, sum(bytes) OVER recent AS total
        FROM revisions WINDOW recent AS (ORDER BY revision DESC)
      ) WHERE pos >= ? OR total > ?
    )
  `)
  const read = () => decode(latest.get())

  function write(input, restore) {
    if (!Number.isSafeInteger(input?.baseRevision) || input.baseRevision < 0) {
      throw problem('invalid', 'Expected a non-negative base revision.')
    }
    return transaction(db, () => {
      const current = read()
      if (current.revision !== input.baseRevision) {
        throw problem('conflict', 'The workspace has changed. Reload it before saving.', {
          currentRevision: current.revision,
        })
      }
      let data
      if (restore) {
        if (!Number.isSafeInteger(input.revision) || input.revision < 1) {
          throw problem('invalid', 'Expected a positive revision to restore.')
        }
        const row = byRevision.get(input.revision)
        if (!row) throw problem('not_found', 'This revision is no longer available.')
        data = row.workspace
      } else {
        try {
          data = JSON.stringify(input.workspace)
        } catch {
          throw problem('invalid', 'Workspace must contain JSON data.')
        }
      }
      if (!data) throw problem('invalid', 'Expected a Niten workspace.')
      const bytes = Buffer.byteLength(data)
      if (bytes > maxBytes) throw problem('too_large', 'Workspace exceeds 32 MiB.')
      const workspace = JSON.parse(data)
      if (!validWorkspace(workspace))
        throw problem('invalid', 'Expected a version 1 workspace with at least one StructureDefinition.')
      if (!restore && isDeepStrictEqual(current.workspace, workspace)) return current

      const revision = current.revision + 1
      const updatedAt = Date.now()
      prune.run(maxRevisions, maxBytes - bytes)
      if (input.requireRollback && (!current.revision || !byRevision.get(current.revision)))
        throw problem(
          'too_large',
          'Migration would evict the rollback revision. Reduce the workspace size first.'
        )
      insert.run(revision, updatedAt, data)
      return { revision, workspace, updatedAt }
    })
  }
  return {
    read,
    readRevision(revision) {
      if (!Number.isSafeInteger(revision) || revision < 1)
        throw problem('invalid', 'Expected a positive revision number.')
      const row = byRevision.get(revision)
      if (!row) throw problem('not_found', 'Revision ' + revision + ' is no longer available. Reopen history.')
      return decode(row)
    },
    save: (input) => write(input, false),
    history: () =>
      summaries.all().map(({ pins, ...row }, i, rows) => {
        const newer = rows[i - 1]?.pins
        if (!pins || !newer || pins === newer) return row
        const after = JSON.parse(newer)
        const changes = new Set()
        for (const [url, pin] of Object.entries(JSON.parse(pins))) {
          const next = after[url]
          if (next && next.version !== pin.version)
            changes.add(pin.name + ' ' + pin.version + ' → ' + next.version)
        }
        return changes.size ? { ...row, beforeUpdate: [...changes] } : row
      }),
    restore: (input) => write(input, true),
    close() {
      if (db.isOpen) db.close()
    },
  }
}

export function openStore(filename) {
  if (typeof filename !== 'string' || !filename.trim() || filename.includes('\0')) {
    throw problem('invalid', 'Expected a database filename.')
  }
  const path = resolve(filename)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const sidecars = ['-wal', '-shm', '-journal'].map((suffix) => path + suffix)
  for (const file of sidecars) checkFile(file)
  if (!checkFile(path)) {
    try {
      closeSync(openSync(path, 'wx', 0o600))
    } catch (error) {
      if (error.code !== 'EEXIST' || !checkFile(path)) throw error
    }
  }

  const db = new DatabaseSync(path, { timeout: 5000 })
  try {
    db.enableDefensive?.(true)
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL; PRAGMA temp_store = MEMORY')
    migrate(db)
    checkFile(path, true)
    for (const file of sidecars) checkFile(file, true)
    if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') {
      throw problem('invalid_store', 'WAL mode is unavailable for this database.')
    }
    db.exec('PRAGMA wal_autocheckpoint = 512; PRAGMA journal_size_limit = 4194304')
    return commands(db)
  } catch (error) {
    db.close()
    throw error
  }
}
