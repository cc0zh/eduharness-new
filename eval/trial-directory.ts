import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const root = () => resolve("eval/out");
const prefix = "engineering-trial-";

export function createTrialDirectory() {
  mkdirSync(root(), { recursive: true });
  return mkdtempSync(join(root(), prefix));
}

export function requireTrialDirectory(path: string) {
  const directory = realpathSync(path);
  if (dirname(directory) !== realpathSync(root()) || !basename(directory).startsWith(prefix)) {
    throw new Error("Engineering trial artifacts belong under eval/out/engineering-trial-*.");
  }
  return directory;
}
