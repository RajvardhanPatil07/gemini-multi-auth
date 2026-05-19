import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AuthTypeSchema, type AuthType } from "./auth-types.js";
import { CliError } from "./errors.js";
import { managerRoot, normalizePathForStore } from "./paths.js";
import { deleteVaultSecrets, secretId, setVaultSecret } from "./vault.js";

export const STORE_VERSION = 1;

const ProfileSchema = z.object({
  name: z.string().min(1),
  dirName: z.string().min(1),
  authType: AuthTypeSchema,
  env: z.record(z.string(), z.string()).default({}),
  secretEnv: z
    .record(
      z.string(),
      z.object({
        vaultId: z.string().min(1)
      })
    )
    .default({}),
  createdAt: z.string(),
  updatedAt: z.string(),
  notes: z.string().optional()
});

const FailoverCooldownSchema = z.object({
  until: z.string(),
  reason: z.string(),
  lastFailureAt: z.string(),
  exitCode: z.number().optional(),
  matchedPattern: z.string().optional()
});

const FailoverSchema = z
  .object({
    profiles: z.array(z.string()).default([]),
    cooldowns: z.record(z.string(), FailoverCooldownSchema).default({})
  })
  .default({ profiles: [], cooldowns: {} });

const StoreSchema = z.object({
  version: z.literal(STORE_VERSION),
  activeProfile: z.string().optional(),
  profiles: z.record(z.string(), ProfileSchema).default({}),
  projectPins: z.record(z.string(), z.string()).default({}),
  failover: FailoverSchema
});

export type Profile = z.infer<typeof ProfileSchema>;
export type FailoverCooldown = z.infer<typeof FailoverCooldownSchema>;
export type Store = z.infer<typeof StoreSchema>;

export interface ProfileInput {
  name: string;
  authType: AuthType;
  env?: Record<string, string>;
  secretEnv?: Record<string, string>;
  notes?: string;
}

const SENSITIVE_ENV_KEYS = new Set(["GEMINI_API_KEY", "GOOGLE_API_KEY"]);

export function storePath(root = managerRoot()): string {
  return path.join(root, "profiles.json");
}

export function profileHome(profile: Profile, root = managerRoot()): string {
  return path.join(root, "profiles", profile.dirName, "home");
}

export function profileGeminiDir(profile: Profile, root = managerRoot()): string {
  return path.join(profileHome(profile, root), ".gemini");
}

export function defaultStore(): Store {
  return {
    version: STORE_VERSION,
    profiles: {},
    projectPins: {},
    failover: { profiles: [], cooldowns: {} }
  };
}

export async function loadStore(root = managerRoot()): Promise<Store> {
  try {
    const raw = await fs.readFile(storePath(root), "utf8");
    return StoreSchema.parse(JSON.parse(raw));
  } catch (error: unknown) {
    if (isNodeError(error, "ENOENT")) return defaultStore();
    throw error;
  }
}

export async function saveStore(store: Store, root = managerRoot()): Promise<void> {
  await ensurePrivateDir(root);
  const parsed = StoreSchema.parse(store);
  const target = storePath(root);
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, {
    mode: 0o600
  });
  await fs.rename(temp, target);
  await chmodBestEffort(target, 0o600);
}

export async function upsertProfile(
  input: ProfileInput,
  options: { force?: boolean; setActive?: boolean } = {},
  root = managerRoot()
): Promise<Profile> {
  const name = normalizeProfileName(input.name);
  const store = await loadStore(root);
  const existing = store.profiles[name];

  if (existing && !options.force) {
    throw new CliError(
      `Profile "${name}" already exists. Re-run with --force to replace its configuration.`
    );
  }

  const now = new Date().toISOString();
  assertNoPlaintextSecrets(input.env ?? {});
  const dirName = existing?.dirName ?? makeProfileDirName(name);
  const profile: Profile = {
    name,
    dirName,
    authType: input.authType,
    env: input.env ?? {},
    secretEnv: buildSecretRefs(
      existing && !options.force ? existing.secretEnv : {},
      input.secretEnv ?? {},
      dirName
    ),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    notes: input.notes
  };

  const removedSecretIds = Object.entries(existing?.secretEnv ?? {})
    .filter(([key]) => !Object.hasOwn(profile.secretEnv, key))
    .map(([, ref]) => ref.vaultId);

  store.profiles[name] = profile;
  if (options.setActive ?? !store.activeProfile) {
    store.activeProfile = name;
  }

  await deleteVaultSecrets(root, removedSecretIds);
  for (const [envKey, value] of Object.entries(input.secretEnv ?? {})) {
    await setVaultSecret(root, secretId(profile, envKey), value);
  }
  await writeProfileFiles(profile, root);
  await saveStore(store, root);
  return profile;
}

export async function setActiveProfile(name: string, root = managerRoot()): Promise<Profile> {
  const normalized = normalizeProfileName(name);
  const store = await loadStore(root);
  const profile = store.profiles[normalized];
  if (!profile) throw new CliError(`Profile "${normalized}" does not exist.`);
  store.activeProfile = normalized;
  await saveStore(store, root);
  return profile;
}

export async function setProjectPin(
  profileName: string,
  projectPath: string,
  root = managerRoot()
): Promise<void> {
  const normalized = normalizeProfileName(profileName);
  const store = await loadStore(root);
  if (!store.profiles[normalized]) {
    throw new CliError(`Profile "${normalized}" does not exist.`);
  }
  store.projectPins[normalizePathForStore(projectPath)] = normalized;
  await saveStore(store, root);
}

export async function removeProjectPin(projectPath: string, root = managerRoot()): Promise<boolean> {
  const store = await loadStore(root);
  const key = normalizePathForStore(projectPath);
  const existed = Object.hasOwn(store.projectPins, key);
  delete store.projectPins[key];
  await saveStore(store, root);
  return existed;
}

export async function addFailoverProfiles(
  profileNames: string[],
  root = managerRoot()
): Promise<string[]> {
  const store = await loadStore(root);
  const names = normalizeProfileNames(profileNames);
  assertProfilesExist(store, names);
  for (const name of names) {
    if (!store.failover.profiles.includes(name)) {
      store.failover.profiles.push(name);
    }
  }
  await saveStore(store, root);
  return store.failover.profiles;
}

export async function setFailoverProfiles(
  profileNames: string[],
  root = managerRoot()
): Promise<string[]> {
  const store = await loadStore(root);
  const names = normalizeProfileNames(profileNames);
  assertProfilesExist(store, names);
  store.failover.profiles = [...new Set(names)];
  await saveStore(store, root);
  return store.failover.profiles;
}

export async function removeFailoverProfile(
  profileName: string,
  root = managerRoot()
): Promise<boolean> {
  const normalized = normalizeProfileName(profileName);
  const store = await loadStore(root);
  const before = store.failover.profiles.length;
  store.failover.profiles = store.failover.profiles.filter((name) => name !== normalized);
  delete store.failover.cooldowns[normalized];
  await saveStore(store, root);
  return store.failover.profiles.length !== before;
}

export async function clearFailoverProfiles(root = managerRoot()): Promise<void> {
  const store = await loadStore(root);
  store.failover.profiles = [];
  store.failover.cooldowns = {};
  await saveStore(store, root);
}

export async function markProfileCooldown(
  profileName: string,
  details: {
    until: string;
    reason: string;
    exitCode?: number;
    matchedPattern?: string;
  },
  root = managerRoot()
): Promise<void> {
  const normalized = normalizeProfileName(profileName);
  const store = await loadStore(root);
  if (!store.profiles[normalized]) throw new CliError(`Profile "${normalized}" does not exist.`);
  store.failover.cooldowns[normalized] = {
    until: details.until,
    reason: details.reason,
    exitCode: details.exitCode,
    matchedPattern: details.matchedPattern,
    lastFailureAt: new Date().toISOString()
  };
  await saveStore(store, root);
}

export async function clearFailoverCooldown(
  profileName?: string,
  root = managerRoot()
): Promise<void> {
  const store = await loadStore(root);
  if (profileName) {
    delete store.failover.cooldowns[normalizeProfileName(profileName)];
  } else {
    store.failover.cooldowns = {};
  }
  await saveStore(store, root);
}

export async function resolveProfile(
  requestedName?: string,
  cwd = process.cwd(),
  root = managerRoot()
): Promise<{ profile: Profile; source: "requested" | "project" | "active"; store: Store }> {
  const store = await loadStore(root);
  if (requestedName) {
    const name = normalizeProfileName(requestedName);
    const profile = store.profiles[name];
    if (!profile) throw new CliError(`Profile "${name}" does not exist.`);
    return { profile, source: "requested", store };
  }

  const projectProfileName = findProjectPin(store, cwd);
  if (projectProfileName) {
    const profile = store.profiles[projectProfileName];
    if (profile) return { profile, source: "project", store };
  }

  if (store.activeProfile) {
    const profile = store.profiles[store.activeProfile];
    if (profile) return { profile, source: "active", store };
  }

  throw new CliError(
    "No active Gemini profile. Create one with `gemini-multi-auth login google --name personal` or `gemini-multi-auth login api-key --name ai`."
  );
}

export function findProjectPin(store: Store, cwd: string): string | undefined {
  const normalizedCwd = normalizePathForStore(cwd);
  const candidates = Object.entries(store.projectPins)
    .map(([projectPath, profileName]) => ({
      projectPath: normalizePathForStore(projectPath),
      profileName
    }))
    .filter(
      ({ projectPath }) =>
        normalizedCwd === projectPath ||
        normalizedCwd.startsWith(`${projectPath}${path.sep}`)
    )
    .sort((a, b) => b.projectPath.length - a.projectPath.length);

  return candidates[0]?.profileName;
}

export async function writeProfileFiles(profile: Profile, root = managerRoot()): Promise<void> {
  const geminiDir = profileGeminiDir(profile, root);
  await ensurePrivateDir(geminiDir);

  const settings = {
    security: {
      auth: {
        selectedType: profile.authType
      }
    }
  };

  const settingsPath = path.join(geminiDir, "settings.json");
  await fs.writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, {
    mode: 0o600
  });
  await chmodBestEffort(settingsPath, 0o600);

  const envPath = path.join(geminiDir, ".env");
  await fs.writeFile(envPath, formatEnvFile(profile.env), { mode: 0o600 });
  await chmodBestEffort(envPath, 0o600);
}

export async function removeProfile(
  name: string,
  root = managerRoot()
): Promise<Profile> {
  const normalized = normalizeProfileName(name);
  const store = await loadStore(root);
  const profile = store.profiles[normalized];
  if (!profile) throw new CliError(`Profile "${normalized}" does not exist.`);

  delete store.profiles[normalized];
  if (store.activeProfile === normalized) {
    store.activeProfile = undefined;
  }
  for (const [projectPath, profileName] of Object.entries(store.projectPins)) {
    if (profileName === normalized) {
      delete store.projectPins[projectPath];
    }
  }
  store.failover.profiles = store.failover.profiles.filter((profileName) => profileName !== normalized);
  delete store.failover.cooldowns[normalized];

  await deleteVaultSecrets(
    root,
    Object.values(profile.secretEnv).map((ref) => ref.vaultId)
  );
  await fs.rm(path.join(root, "profiles", profile.dirName), {
    recursive: true,
    force: true
  });
  await saveStore(store, root);
  return profile;
}

export function normalizeProfileName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new CliError("Profile name cannot be empty.");
  return trimmed;
}

function makeProfileDirName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const hash = crypto.createHash("sha256").update(name).digest("hex").slice(0, 12);
  return `${slug || "profile"}-${hash}`;
}

function buildSecretRefs(
  existingRefs: Profile["secretEnv"],
  secretValues: Record<string, string>,
  dirName: string
): Profile["secretEnv"] {
  const refs: Profile["secretEnv"] = { ...existingRefs };
  const pseudoProfile = { dirName } as Profile;
  for (const envKey of Object.keys(secretValues)) {
    refs[envKey] = { vaultId: secretId(pseudoProfile, envKey) };
  }
  return refs;
}

function assertNoPlaintextSecrets(env: Record<string, string>): void {
  const sensitiveKeys = Object.keys(env).filter((key) => SENSITIVE_ENV_KEYS.has(key));
  if (sensitiveKeys.length > 0) {
    throw new CliError(
      `Refusing to store sensitive env keys in plaintext profile config: ${sensitiveKeys.join(", ")}. Use secretEnv/vault-backed command options instead.`
    );
  }
}

function normalizeProfileNames(profileNames: string[]): string[] {
  const names = profileNames.flatMap((name) => name.split(",")).map(normalizeProfileName);
  if (names.length === 0) throw new CliError("At least one profile is required.");
  return names;
}

function assertProfilesExist(store: Store, profileNames: string[]): void {
  const missing = profileNames.filter((name) => !store.profiles[name]);
  if (missing.length > 0) {
    throw new CliError(`Profile(s) not found: ${missing.join(", ")}`);
  }
}

function formatEnvFile(env: Record<string, string>): string {
  const lines = Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

async function ensurePrivateDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await chmodBestEffort(dir, 0o700);
}

async function chmodBestEffort(target: string, mode: number): Promise<void> {
  try {
    await fs.chmod(target, mode);
  } catch {
    // Some filesystems ignore POSIX modes. Creation still succeeds.
  }
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}
