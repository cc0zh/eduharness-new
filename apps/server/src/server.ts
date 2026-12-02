import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { openDatabase } from "./database.js";
import { deepSeekTeacher, loadDeepSeekKey } from "./deepseek.js";

const key = loadDeepSeekKey();
const database = openDatabase(process.env.DB_PATH ?? "data.sqlite");
const app = createApp(database, key ? deepSeekTeacher(key) : undefined);
const server = serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    database.close();
  });
}
