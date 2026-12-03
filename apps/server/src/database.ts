import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

export function openDatabase(filename: string): DatabaseSync {
  const database = new DatabaseSync(filename, {
    timeout: 5000,
    enableForeignKeyConstraints: true,
  });
  database.exec(schema);
  // Day 0 databases already have these tables. Add columns without rewriting history.
  transaction(database, () => {
    // Older experiment databases have a column-local CHECK. Retire that metadata
    // in place; rebuilding sessions would put its dependent history at risk.
    if (database.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'arm'").get())
      database.exec("ALTER TABLE sessions DROP COLUMN arm");
    addColumns(database, "sessions", {
      round: "INTEGER NOT NULL DEFAULT 0",
      pending_tool_call_id: "TEXT",
      lesson_json: "TEXT NOT NULL DEFAULT '{}'",
    });
    addColumns(database, "messages", { run_id: "TEXT" });
    addColumns(database, "question_commitments", {
      answer_points_json: "TEXT NOT NULL DEFAULT '[]'",
    });
    addColumns(database, "run_telemetry", { run_id: "TEXT", seq: "INTEGER CHECK (seq > 0)" });
    database.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS telemetry_session_seq ON run_telemetry(session_id, seq)",
    );
  });
  return database;
}

function addColumns(database: DatabaseSync, table: string, definitions: Record<string, string>) {
  const columns = new Set(
    database
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((r) => r.name),
  );
  for (const [name, definition] of Object.entries(definitions)) {
    if (!columns.has(name)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

export function transaction<T>(database: DatabaseSync, write: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
