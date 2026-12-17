/**
 * Cross-runtime SQLite database loader supporting both Bun (`bun:sqlite`)
 * and Node.js (`node:sqlite` DatabaseSync) with a unified `.run()` / `.query()` API.
 */
export interface UnifiedSqliteStatement {
  get(...params: any[]): any;
  all(...params: any[]): any[];
}

export interface UnifiedSqliteDatabase {
  run(sql: string, params?: any[]): any;
  query(sql: string): UnifiedSqliteStatement;
  close(): void;
}

export async function openSqliteDatabase(dbPath: string): Promise<UnifiedSqliteDatabase> {
  if (typeof Bun !== "undefined") {
    const mod = await import("bun:sqlite");
    return new mod.Database(dbPath) as unknown as UnifiedSqliteDatabase;
  }

  const nodeSqlite = await import("node:sqlite");
  const db = new (nodeSqlite as any).DatabaseSync(dbPath);
  return {
    run(sql: string, params?: any[]) {
      const stmt = db.prepare(sql);
      return Array.isArray(params) && params.length > 0 ? stmt.run(...params) : stmt.run();
    },
    query(sql: string): UnifiedSqliteStatement {
      const stmt = db.prepare(sql);
      return {
        get: (...params: any[]) => stmt.get(...params),
        all: (...params: any[]) => stmt.all(...params)
      };
    },
    close() {
      db.close();
    }
  };
}
