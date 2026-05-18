import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { Profile } from "./store.js";

const VAULT_VERSION = 1;
const VAULT_FILE = "secrets.json";
const KEY_LENGTH = 32;

const VaultSecretSchema = z.object({
  algorithm: z.literal("aes-256-gcm"),
  iv: z.string(),
  tag: z.string(),
  ciphertext: z.string(),
  updatedAt: z.string()
});

const VaultSchema = z.object({
  version: z.literal(VAULT_VERSION),
  secrets: z.record(z.string(), VaultSecretSchema).default({})
});

type Vault = z.infer<typeof VaultSchema>;
type VaultSecret = z.infer<typeof VaultSecretSchema>;

export function vaultPath(root: string): string {
  return path.join(root, VAULT_FILE);
}

export function secretId(profile: Profile, envKey: string): string {
  return `${profile.dirName}:${envKey}`;
}

export async function setVaultSecret(
  root: string,
  id: string,
  value: string
): Promise<void> {
  const vault = await loadVault(root);
  vault.secrets[id] = encrypt(value);
  await saveVault(root, vault);
}

export async function getVaultSecret(root: string, id: string): Promise<string | undefined> {
  const vault = await loadVault(root);
  const secret = vault.secrets[id];
  if (!secret) return undefined;
  return decrypt(secret);
}

export async function deleteVaultSecrets(root: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const vault = await loadVault(root);
  for (const id of ids) {
    delete vault.secrets[id];
  }
  await saveVault(root, vault);
}

export async function loadProfileSecretEnv(
  root: string,
  profile: Profile
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    Object.entries(profile.secretEnv).map(async ([envKey, ref]) => {
      const value = await getVaultSecret(root, ref.vaultId);
      return value === undefined ? undefined : ([envKey, value] as const);
    })
  );

  return Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry !== undefined));
}

async function loadVault(root: string): Promise<Vault> {
  try {
    const raw = await fs.readFile(vaultPath(root), "utf8");
    return VaultSchema.parse(JSON.parse(raw));
  } catch (error: unknown) {
    if (isNodeError(error, "ENOENT")) {
      return { version: VAULT_VERSION, secrets: {} };
    }
    throw error;
  }
}

async function saveVault(root: string, vault: Vault): Promise<void> {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const target = vaultPath(root);
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(VaultSchema.parse(vault), null, 2)}\n`, {
    mode: 0o600
  });
  await fs.rename(temp, target);
  await chmodBestEffort(target, 0o600);
}

function encrypt(value: string): VaultSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    updatedAt: new Date().toISOString()
  };
}

function decrypt(secret: VaultSecret): string {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveKey(),
    Buffer.from(secret.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(secret.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(secret.ciphertext, "base64")),
    decipher.final()
  ]);
  return plaintext.toString("utf8");
}

function deriveKey(): Buffer {
  const user = os.userInfo().username;
  const salt = `${os.hostname()}-${user}-gemini-multi-auth-vault`;
  return crypto.scryptSync("gemini-multi-auth", salt, KEY_LENGTH);
}

async function chmodBestEffort(target: string, mode: number): Promise<void> {
  try {
    await fs.chmod(target, mode);
  } catch {
    // Some filesystems ignore POSIX modes.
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
