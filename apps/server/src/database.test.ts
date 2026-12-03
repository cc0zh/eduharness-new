import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";
import { SessionStore } from "./session-store.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SQLite Day 0 schema", () => {
  it("reopens an experiment database without rewriting sessions, messages or locks", () => {
    const directory = mkdtempSync(join(tmpdir(), "eduharness-migration-"));
    directories.push(directory);
    const filename = join(directory, "legacy.sqlite");
    const legacy = openDatabase(filename);
    try {
      legacy.exec(`ALTER TABLE sessions ADD COLUMN arm TEXT NOT NULL DEFAULT 'S'
        CHECK (arm IN ('S', 'B', 'C'));
        INSERT INTO sessions (session_id, created_at, updated_at, phase, status, arm)
          VALUES ('old-s', 1, 2, 'teach', 'active', 'S'),
                 ('old-b', 3, 4, 'probe', 'active', 'B'),
                 ('old-c', 5, 6, 'practice', 'active', 'C');
        INSERT INTO messages (message_id, session_id, seq, role, native_json, created_at)
          VALUES ('message', 'old-c', 1, 'user', '{"role":"user","content":"old"}', 6);
        INSERT INTO question_commitments (session_id, tool_call_id, run_id, awaiting_seq, committed_key)
          VALUES ('old-s', 'q', 'run', 1, x'00FF');`);
    } finally {
      legacy.close();
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      using database = openDatabase(filename);
      const store = new SessionStore(database);
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(database.prepare("PRAGMA table_info(sessions)").all()).not.toContainEqual(
        expect.objectContaining({ name: "arm" }),
      );
      expect(store.session("old-s")).toMatchObject({ phase: "teach", updatedAt: 2 });
      expect(store.session("old-b")).toMatchObject({ phase: "probe", updatedAt: 4 });
      expect(store.session("old-c")).toMatchObject({ phase: "practice", updatedAt: 6 });
      expect(store.messages("old-c")[0]?.message).toMatchObject({ content: "old" });
      expect(store.commitment("old-s", "q")?.bytes).toEqual(Uint8Array.of(0, 255));
      expect(() => database.exec("DELETE FROM question_commitments")).toThrow("immutable");
      expect(store.session(store.create())?.phase).toBe("probe");
    }
  });
  it("compliance: immutable — rejects update, replace, and direct or cascading delete", () => {
    const database = openDatabase(":memory:");
    try {
      database.exec(`INSERT INTO sessions (session_id, created_at, updated_at, phase, status)
        VALUES ('session', 1, 1, 'teach', 'active');
        INSERT INTO question_commitments (session_id, tool_call_id, run_id, awaiting_seq, committed_key)
        VALUES ('session', 'question', 'run', 1, x'00FF');`);
      expect(() => database.exec("DELETE FROM question_commitments")).toThrow("immutable");
      expect(() =>
        database.exec(`UPDATE question_commitments SET committed_key = x'AA', awaiting_seq = 2`),
      ).toThrow("immutable");
      expect(() =>
        database.exec(`INSERT OR REPLACE INTO question_commitments
        (session_id, tool_call_id, run_id, awaiting_seq, committed_key)
        VALUES ('session', 'question', 'different-run', 2, x'AA')`),
      ).toThrow("already exists");
      expect(() => database.exec("DELETE FROM sessions WHERE session_id = 'session'")).toThrow(
        "immutable",
      );
      expect(
        database
          .prepare(
            "SELECT awaiting_seq AS seq, hex(committed_key) AS bytes FROM question_commitments",
          )
          .get(),
      ).toEqual({ seq: 1, bytes: "00FF" });
    } finally {
      database.close();
    }
  });

  it("creates the schema, round-trips messages by seq, and rolls back a transaction", () => {
    const directory = mkdtempSync(join(tmpdir(), "eduharness-sqlite-"));
    directories.push(directory);
    const database = openDatabase(join(directory, "smoke.sqlite"));

    try {
      expect(database.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
      expect(database.prepare("PRAGMA foreign_keys").get()).toMatchObject({ foreign_keys: 1 });
      const tables = database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name);
      expect(tables).toEqual([
        "answer_submissions",
        "compactions",
        "messages",
        "model_requests",
        "question_commitments",
        "run_telemetry",
        "sessions",
      ]);

      database
        .prepare(
          "INSERT INTO sessions (session_id, created_at, updated_at, phase, status) VALUES (?, ?, ?, ?, ?)",
        )
        .run("session-1", 1, 1, "probe", "active");
      const insertMessage = database.prepare(
        "INSERT INTO messages (message_id, session_id, seq, role, native_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      );
      insertMessage.run("message-2", "session-1", 2, "assistant", '{"text":"second"}', 2);
      insertMessage.run("message-1", "session-1", 1, "user", '{"text":"first"}', 1);
      expect(
        database
          .prepare("SELECT seq, native_json FROM messages WHERE session_id = ? ORDER BY seq")
          .all("session-1"),
      ).toEqual([
        { seq: 1, native_json: '{"text":"first"}' },
        { seq: 2, native_json: '{"text":"second"}' },
      ]);

      expect(() => {
        database.exec("BEGIN;");
        insertMessage.run("rolled-back", "session-1", 3, "assistant", "{}", 3);
        database.exec("ROLLBACK;");
      }).not.toThrow();
      expect(
        database
          .prepare("SELECT COUNT(*) AS count FROM messages WHERE message_id = ?")
          .get("rolled-back"),
      ).toMatchObject({ count: 0 });
    } finally {
      database.close();
    }
  });
});
