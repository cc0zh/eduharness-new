import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { openDatabase } from "./database.js";

const database = openDatabase(process.env.DB_PATH ?? "data.sqlite");
const server = serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000) });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    database.close();
  });
}
