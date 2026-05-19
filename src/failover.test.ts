import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyFailover, parseDuration, runAuto, selectRunnableProfiles } from "./failover.js";
import {
  addFailoverProfiles,
  loadStore,
  markProfileCooldown,
  setFailoverProfiles,
  upsertProfile
} from "./store.js";

let root: string;
let oldPath: string | undefined;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-multi-auth-failover-test-"));
  oldPath = process.env["PATH"];
});

afterEach(async () => {
  process.env["PATH"] = oldPath;
  await fs.rm(root, { recursive: true, force: true });
});

describe("failover", () => {
  it("classifies quota/rate/credit failures only", () => {
    expect(classifyFailover("Error: quota exceeded", 1).shouldFailover).toBe(true);
    expect(classifyFailover("HTTP 429: too many requests", 1).reason).toBe("rate-limit");
    expect(classifyFailover("insufficient credits", 1).reason).toBe("credits");
    expect(classifyFailover("syntax error in prompt file", 1).shouldFailover).toBe(false);
    expect(classifyFailover("quota exceeded", 0).shouldFailover).toBe(false);
  });

  it("parses cooldown durations", () => {
    expect(parseDuration("30m")).toBe(30 * 60 * 1000);
    expect(parseDuration("2h")).toBe(2 * 60 * 60 * 1000);
    expect(parseDuration("1d")).toBe(24 * 60 * 60 * 1000);
  });

  it("manages fallback pool and cooldown selection", async () => {
    await upsertProfile({ name: "first", authType: "oauth-personal" }, {}, root);
    await upsertProfile({ name: "second", authType: "oauth-personal" }, { setActive: false }, root);

    expect(await addFailoverProfiles(["first", "second"], root)).toEqual(["first", "second"]);
    expect(await setFailoverProfiles(["second", "first"], root)).toEqual(["second", "first"]);

    await markProfileCooldown(
      "second",
      {
        until: new Date(Date.now() + 60_000).toISOString(),
        reason: "quota"
      },
      root
    );

    const store = await loadStore(root);
    const selected = selectRunnableProfiles(store, store.failover.profiles);
    expect(selected.runnable.map((profile) => profile.name)).toEqual(["first"]);
    expect(selected.coolingDown.map(({ profile }) => profile.name)).toEqual(["second"]);
  });

  it("runs the next profile when the first profile hits quota", async () => {
    const binDir = path.join(root, "bin");
    await fs.mkdir(binDir, { recursive: true });
    await fs.writeFile(
      path.join(binDir, "gemini"),
      [
        "#!/usr/bin/env node",
        "if (process.env.FAKE_GEMINI_BEHAVIOR === 'quota') {",
        "  console.error('quota exceeded: 429 too many requests');",
        "  process.exit(1);",
        "}",
        "console.log('success from fake gemini');",
        "process.exit(0);"
      ].join("\n"),
      { mode: 0o755 }
    );
    process.env["PATH"] = `${binDir}${path.delimiter}${oldPath ?? ""}`;

    await upsertProfile(
      {
        name: "first",
        authType: "oauth-personal",
        env: { FAKE_GEMINI_BEHAVIOR: "quota" }
      },
      {},
      root
    );
    await upsertProfile(
      {
        name: "second",
        authType: "oauth-personal",
        env: { FAKE_GEMINI_BEHAVIOR: "success" }
      },
      { setActive: false },
      root
    );
    await setFailoverProfiles(["first", "second"], root);

    const code = await runAuto({
      args: ["-p", "hello"],
      cooldownMs: 60_000,
      root
    });

    expect(code).toBe(0);
    const store = await loadStore(root);
    expect(store.failover.cooldowns["first"]?.reason).toBe("rate-limit");
    expect(store.failover.cooldowns["second"]).toBeUndefined();
  });
});
