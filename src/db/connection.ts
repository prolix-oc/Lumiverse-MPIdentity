import { Database } from "bun:sqlite";
import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { env } from "../env";

let db: Database | null = null;

function applyPragmas(database: Database): void {
  // WAL for concurrent readers + a single writer; NORMAL sync is the standard
  // WAL durability/perf trade-off; busy_timeout avoids spurious SQLITE_BUSY.
  database.run("PRAGMA journal_mode = WAL");
  database.run("PRAGMA synchronous = NORMAL");
  database.run("PRAGMA foreign_keys = ON");
  database.run("PRAGMA busy_timeout = 5000");
}

export function initDatabase(path?: string): Database {
  if (db) return db;
  const dbPath = path || `${env.dataDir}/mpidentity.db`;
  if (dbPath !== ":memory:") {
    const dir = dirname(dbPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  db = new Database(dbPath);
  applyPragmas(db);
  return db;
}

export function getDb(): Database {
  if (!db) throw new Error("Database not initialized. Call initDatabase() first.");
  return db;
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
  }
}
