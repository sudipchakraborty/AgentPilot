import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';

export type Db = DatabaseSync;
export const id = (): string => randomUUID();

/** Execute a parameterized mutation. */
export function run(db: Db, sql: string, ...params: SQLInputValue[]) {
  return db.prepare(sql).run(...params);
}

/** Read zero or one record from a parameterized statement. */
export function one<T>(db: Db, sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}

/** Read records from a parameterized statement. */
export function all<T>(db: Db, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

let savepoint = 0;
/** Start an immediate SQLite transaction or nest within the caller's transaction. */
export function tx<T>(db: Db, operation: () => T): T {
  const inner = db.isTransaction;
  const name = 'office_' + ++savepoint;
  db.exec(inner ? 'SAVEPOINT ' + name : 'BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec(inner ? 'RELEASE ' + name : 'COMMIT');
    return result;
  } catch (error) {
    db.exec(inner ? 'ROLLBACK TO ' + name + '; RELEASE ' + name : 'ROLLBACK');
    throw error;
  }
}

/** Read a consistent WAL snapshot without reserving the writer lock. */
export function readSnapshot<T>(db: Db, operation: () => T): T {
  if (db.isTransaction) return operation();
  db.exec('BEGIN DEFERRED');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Open a workspace database and apply each pending migration exactly once. */
export function openDb(filename: string, migrations = new URL('./migrations/', import.meta.url)): Db {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { timeout: 5000 });
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');
    for (const name of readdirSync(migrations).filter(file => /^\d+-.+\.sql$/.test(file)).sort()) {
      tx(db, () => {
        if (one(db, 'SELECT name FROM schema_migrations WHERE name=?', name)) return;
        db.exec(readFileSync(new URL(name, migrations), 'utf8'));
        run(db, 'INSERT INTO schema_migrations VALUES (?)', name);
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
