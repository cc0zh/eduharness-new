import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { preregistration } from "./preregistration.js";

describe("preregistration source", () => {
  it("keeps the human-readable protocol block identical to the machine-readable contract", () => {
    const markdown = readFileSync(new URL("../docs/preregistration.md", import.meta.url), "utf8");
    const match = markdown.match(/```json preregistration-data\r?\n([\s\S]*?)\r?\n```/);
    expect(match, "docs/preregistration.md needs its locked JSON block").not.toBeNull();
    if (!match) throw new Error("missing preregistration JSON block");
    expect(JSON.parse(match[1])).toEqual(preregistration);
  });
});
