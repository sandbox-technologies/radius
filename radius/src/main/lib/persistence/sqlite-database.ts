import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { normalizeSqliteBindArgs } from '../encoding/safe-utf8.ts'

// How long a write blocks waiting for another process/connection to release the
// write lock before SQLite reports SQLITE_BUSY ("database is locked").
const SQLITE_BUSY_TIMEOUT_MS = 5_000

export interface StatementLike {
  run(...args: unknown[]): unknown
  get(...args: unknown[]): unknown
  all(...args: unknown[]): unknown[]
  iterate?(...args: unknown[]): Iterable<unknown>
}

export interface SqliteDatabaseLike {
  close?(): void
  exec(sql: string): unknown
  /** Opt in only for position-based reads that also accept named rows from older stores. */
  prepare(sql: string, options?: { preferArrayRows?: boolean }): StatementLike
  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T
}

interface NodeSqliteDatabase {
  close(): void
  exec(sql: string): unknown
  prepare(sql: string): StatementLike & { setReturnArrays?(enabled: boolean): void }
}

interface NodeSqliteModule {
  DatabaseSync: new (dbPath: string) => NodeSqliteDatabase
}

class SafeUtf8StatementAdapter implements StatementLike {
  private readonly statement: StatementLike

  constructor(statement: StatementLike) {
    this.statement = statement
  }

  run(...args: unknown[]): unknown {
    return this.statement.run(...normalizeSqliteBindArgs(args))
  }

  get(...args: unknown[]): unknown {
    return this.statement.get(...normalizeSqliteBindArgs(args))
  }

  all(...args: unknown[]): unknown[] {
    return this.statement.all(...normalizeSqliteBindArgs(args))
  }

  iterate(...args: unknown[]): Iterable<unknown> {
    const values = normalizeSqliteBindArgs(args)
    return this.statement.iterate?.(...values) ?? this.statement.all(...values)
  }
}

class NodeSqliteDatabaseAdapter implements SqliteDatabaseLike {
  private readonly db: NodeSqliteDatabase

  constructor(db: NodeSqliteDatabase) {
    this.db = db
  }

  close(): void {
    this.db.close()
  }

  exec(sql: string): unknown {
    return this.db.exec(sql)
  }

  prepare(sql: string, options?: { preferArrayRows?: boolean }): StatementLike {
    const statement = this.db.prepare(sql)
    if (options?.preferArrayRows) statement.setReturnArrays?.(true)
    return new SafeUtf8StatementAdapter(statement)
  }

  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T {
    return ((...args: Parameters<T>) => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const result = fn(...args)
        this.db.exec('COMMIT')
        return result
      } catch (error) {
        try {
          this.db.exec('ROLLBACK')
        } catch {
          // Preserve the original transaction failure.
        }
        throw error
      }
    }) as T
  }
}

export function defaultUserDataSqlitePath(fileName: string): string {
  let userData = process.cwd()
  try {
    const req = createRequire(import.meta.url)
    const electron = req('electron') as { app?: { getPath?: (key: string) => string } }
    userData = electron.app?.getPath?.('userData') ?? userData
  } catch {
    // Unit tests outside Electron use cwd.
  }
  if (!existsSync(userData)) mkdirSync(userData, { recursive: true })
  return path.join(userData, fileName)
}

function requireNodeSqlite(): NodeSqliteModule {
  const req = createRequire(import.meta.url)
  try {
    return req('node:sqlite') as NodeSqliteModule
  } catch (error) {
    throw new Error(
      'Radius persistence requires Electron/Node with node:sqlite support. Durable persistence is unavailable.',
      { cause: error },
    )
  }
}

export function openSqliteDatabase(options: {
  dbPath?: string
  db?: SqliteDatabaseLike
  defaultFileName?: string
} = {}): SqliteDatabaseLike {
  if (options.db) return options.db
  const dbPath = options.dbPath ?? defaultUserDataSqlitePath(options.defaultFileName ?? 'agent-chat.sqlite')
  mkdirSync(path.dirname(dbPath), { recursive: true })
  const sqlite = requireNodeSqlite()
  const adapter = new NodeSqliteDatabaseAdapter(new sqlite.DatabaseSync(dbPath))
  // Radius runs multiple instances against one shared ~/.radius/state DB (installed app +
  // dev build, main process + agent-host). WAL permits concurrent writers, but the
  // node:sqlite default busy_timeout is 0, so a write that hits a momentarily-held
  // write lock throws "database is locked" instead of waiting. Give writers a window
  // to serialize behind each other rather than fail the turn.
  adapter.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`)
  return adapter
}
