import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

export function openDatabase(filename: string): DatabaseSync {
  const database = new DatabaseSync(filename, {
    timeout: 5000,
    enableForeignKeyConstraints: true,
  });
  database.exec(schema);
  database.exec("PRAGMA foreign_keys = ON;");
  return database;
}
