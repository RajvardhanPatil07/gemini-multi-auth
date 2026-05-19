import path from "node:path";
import { authTypeLabel, redactEnvValue } from "./auth-types.js";
import { managerRoot } from "./paths.js";
import { findProjectPin, profileHome, type Profile, type Store } from "./store.js";

export function formatProfileList(store: Store, root = managerRoot()): string {
  const profiles = Object.values(store.profiles);
  if (profiles.length === 0) {
    return "No profiles yet. Create one with `gemini-multi-auth login google --name personal`.";
  }

  const rows = profiles
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((profile) => [
      store.activeProfile === profile.name ? "*" : " ",
      profile.name,
      authTypeLabel(profile.authType),
      Object.keys(profile.env).sort().join(", ") || "-",
      Object.keys(profile.secretEnv).sort().join(", ") || "-",
      profileHome(profile, root)
    ]);

  return table(["", "Profile", "Auth", "Env keys", "Secret env", "Home"], rows);
}

export function formatStatus(params: {
  store: Store;
  profile?: Profile;
  source?: string;
  root?: string;
  cwd?: string;
}): string {
  const root = params.root ?? managerRoot();
  const cwd = params.cwd ?? process.cwd();
  const lines = [`Store: ${root}`];

  const pin = findProjectPin(params.store, cwd);
  lines.push(`Project pin: ${pin ? `${pin} (${nearestPinnedPath(params.store, cwd) ?? "current tree"})` : "none"}`);
  lines.push(`Active profile: ${params.store.activeProfile ?? "none"}`);
  lines.push(`Fallback pool: ${params.store.failover.profiles.length ? params.store.failover.profiles.join(" -> ") : "none"}`);
  const cooldownEntries = Object.entries(params.store.failover.cooldowns)
    .filter(([, cooldown]) => Date.parse(cooldown.until) > Date.now())
    .sort(([a], [b]) => a.localeCompare(b));
  lines.push(
    `Fallback cooldowns: ${
      cooldownEntries.length
        ? cooldownEntries.map(([name, cooldown]) => `${name} until ${cooldown.until}`).join(", ")
        : "none"
    }`
  );

  if (params.profile) {
    lines.push(`Resolved profile: ${params.profile.name}${params.source ? ` (${params.source})` : ""}`);
    lines.push(`Auth: ${authTypeLabel(params.profile.authType)} (${params.profile.authType})`);
    lines.push(`Home: ${profileHome(params.profile, root)}`);
    lines.push("Environment:");
    const entries = Object.entries(params.profile.env).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) {
      lines.push("  none");
    } else {
      for (const [key, value] of entries) {
        lines.push(`  ${key}=${redactEnvValue(key, value)}`);
      }
    }
    const secretKeys = Object.keys(params.profile.secretEnv).sort();
    lines.push("Secret environment:");
    lines.push(secretKeys.length === 0 ? "  none" : `  ${secretKeys.join(", ")} (encrypted local vault)`);
  }

  return lines.join("\n");
}

export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index]?.length ?? 0))
  );

  const formatRow = (row: string[]) =>
    row.map((cell, index) => cell.padEnd(widths[index])).join("  ").trimEnd();

  return [formatRow(headers), formatRow(widths.map((width) => "-".repeat(width))), ...rows.map(formatRow)].join("\n");
}

function nearestPinnedPath(store: Store, cwd: string): string | undefined {
  const normalized = path.resolve(cwd);
  return Object.keys(store.projectPins)
    .filter((candidate) => normalized === path.resolve(candidate) || normalized.startsWith(`${path.resolve(candidate)}${path.sep}`))
    .sort((a, b) => b.length - a.length)[0];
}
