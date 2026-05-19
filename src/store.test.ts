import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildGeminiEnv } from "./env.js";
import {
  CliError
} from "./errors.js";
import {
  findProjectPin,
  loadStore,
  profileGeminiDir,
  profileHome,
  removeProjectPin,
  resolveProfile,
  setProjectPin,
  upsertProfile
} from "./store.js";
import { getVaultSecret, loadProfileSecretEnv, secretId, vaultPath } from "./vault.js";

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-multi-auth-test-"));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("profile store", () => {
  it("creates a profile and writes Gemini settings plus non-sensitive env", async () => {
    const profile = await upsertProfile(
      {
        name: "personal",
        authType: "oauth-personal",
        env: { GOOGLE_GENAI_USE_GCA: "true" }
      },
      {},
      root
    );

    const store = await loadStore(root);
    expect(store.activeProfile).toBe("personal");
    expect(store.profiles["personal"]?.authType).toBe("oauth-personal");
    expect(store.failover.profiles).toEqual([]);

    const settings = JSON.parse(
      await fs.readFile(path.join(profileGeminiDir(profile, root), "settings.json"), "utf8")
    ) as { security: { auth: { selectedType: string } } };
    expect(settings.security.auth.selectedType).toBe("oauth-personal");

    const env = await fs.readFile(path.join(profileGeminiDir(profile, root), ".env"), "utf8");
    expect(env).toContain('GOOGLE_GENAI_USE_GCA="true"');
  });

  it("stores sensitive env values only in the encrypted vault", async () => {
    const profile = await upsertProfile(
      {
        name: "api",
        authType: "gemini-api-key",
        secretEnv: { GEMINI_API_KEY: "abc123" }
      },
      {},
      root
    );

    const profileFile = await fs.readFile(path.join(root, "profiles.json"), "utf8");
    const envFile = await fs.readFile(path.join(profileGeminiDir(profile, root), ".env"), "utf8");
    const vaultFile = await fs.readFile(vaultPath(root), "utf8");

    expect(profileFile).not.toContain("abc123");
    expect(envFile).not.toContain("abc123");
    expect(vaultFile).not.toContain("abc123");

    const secrets = await loadProfileSecretEnv(root, profile);
    expect(secrets["GEMINI_API_KEY"]).toBe("abc123");
  });

  it("rejects sensitive values in plaintext env config", async () => {
    await expect(
      upsertProfile(
        {
          name: "bad",
          authType: "gemini-api-key",
          env: { GEMINI_API_KEY: "abc123" }
        },
        {},
        root
      )
    ).rejects.toBeInstanceOf(CliError);
  });

  it("clears vault refs when a profile is force-replaced with a non-secret auth type", async () => {
    const apiProfile = await upsertProfile(
      {
        name: "shared",
        authType: "gemini-api-key",
        secretEnv: { GEMINI_API_KEY: "abc123" }
      },
      {},
      root
    );
    const oldSecretId = secretId(apiProfile, "GEMINI_API_KEY");

    const googleProfile = await upsertProfile(
      {
        name: "shared",
        authType: "oauth-personal",
        env: { GOOGLE_GENAI_USE_GCA: "true" }
      },
      { force: true },
      root
    );

    expect(googleProfile.secretEnv).toEqual({});
    expect(await getVaultSecret(root, oldSecretId)).toBeUndefined();
  });

  it("resolves project pins before the global active profile", async () => {
    await upsertProfile({ name: "personal", authType: "oauth-personal", env: {} }, {}, root);
    await upsertProfile({ name: "work", authType: "vertex-ai", env: {} }, { setActive: false }, root);

    const project = path.join(root, "repo");
    const nested = path.join(project, "src");
    await fs.mkdir(nested, { recursive: true });
    await setProjectPin("work", project, root);

    const store = await loadStore(root);
    expect(findProjectPin(store, nested)).toBe("work");

    const resolved = await resolveProfile(undefined, nested, root);
    expect(resolved.profile.name).toBe("work");
    expect(resolved.source).toBe("project");

    expect(await removeProjectPin(project, root)).toBe(true);
  });

  it("builds an isolated Gemini runtime environment", async () => {
    const profile = await upsertProfile(
      {
        name: "api",
        authType: "gemini-api-key",
        secretEnv: { GEMINI_API_KEY: "profile-key" }
      },
      {},
      root
    );
    const secretEnv = await loadProfileSecretEnv(root, profile);

    const env = buildGeminiEnv(profile, root, {
      GEMINI_API_KEY: "shell-key",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
      PATH: "/bin"
    }, secretEnv);

    expect(env["GEMINI_API_KEY"]).toBe("profile-key");
    expect(env["GOOGLE_GENAI_USE_VERTEXAI"]).toBeUndefined();
    expect(env["GEMINI_CLI_HOME"]).toBe(profileHome(profile, root));
    expect(env["GEMINI_FORCE_FILE_STORAGE"]).toBe("true");
    expect(env["GEMINI_DEFAULT_AUTH_TYPE"]).toBe("gemini-api-key");
  });
});
