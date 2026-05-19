import { runGeminiForProfile } from "./gemini.js";
import { managerRoot } from "./paths.js";
import {
  clearFailoverCooldown,
  loadStore,
  markProfileCooldown,
  type FailoverCooldown,
  type Profile,
  type Store
} from "./store.js";
import { CliError } from "./errors.js";

const DEFAULT_COOLDOWN_MS = 60 * 60 * 1000;

const QUOTA_PATTERNS: Array<{ reason: string; regex: RegExp }> = [
  { reason: "rate-limit", regex: /\b(429|too many requests|rate[- ]?limit(?:ed)?|resource[_ -]?exhausted)\b/i },
  { reason: "quota", regex: /\b(quota|quota exceeded|exceeded your current quota|limit reached|limit exceeded)\b/i },
  { reason: "credits", regex: /\b(credit|credits|billing|insufficient funds|payment required|402)\b/i }
];

export interface RunAutoOptions {
  profiles?: string[];
  args: string[];
  cooldownMs?: number;
  maxAttempts?: number;
  cwd?: string;
  root?: string;
}

export interface FailoverClassification {
  shouldFailover: boolean;
  reason?: string;
  matchedPattern?: string;
}

export async function runAuto(options: RunAutoOptions): Promise<number> {
  if (options.args.length === 0) {
    throw new CliError(
      "`run-auto` needs a non-interactive Gemini command. Example: `gemini-multi-auth run-auto -- -p \"Say hello\"`."
    );
  }

  const root = options.root ?? managerRoot();
  const cwd = options.cwd ?? process.cwd();
  const store = await loadStore(root);
  const profileNames = resolveCandidateNames(store, options.profiles);
  const candidates = selectRunnableProfiles(store, profileNames, Date.now());

  if (candidates.runnable.length === 0) {
    throw new CliError(formatAllCoolingDownMessage(candidates.coolingDown));
  }

  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const maxAttempts = Math.min(
    options.maxAttempts ?? candidates.runnable.length,
    candidates.runnable.length
  );
  let lastExitCode = 1;

  for (let index = 0; index < maxAttempts; index++) {
    const profile = candidates.runnable[index];
    process.stderr.write(
      `[gemini-multi-auth] Trying profile "${profile.name}" (${index + 1}/${maxAttempts})...\n`
    );

    const result = await runGeminiForProfile({
      profileName: profile.name,
      args: options.args,
      cwd,
      root
    });
    lastExitCode = result.code;

    if (result.code === 0) {
      await clearFailoverCooldown(profile.name, root);
      process.stderr.write(`[gemini-multi-auth] Profile "${profile.name}" succeeded.\n`);
      return 0;
    }

    const classification = classifyFailover(result.output, result.code);
    if (!classification.shouldFailover) {
      process.stderr.write(
        `[gemini-multi-auth] Profile "${profile.name}" failed with a non-quota error; not switching profiles.\n`
      );
      return result.code;
    }

    const until = new Date(Date.now() + cooldownMs).toISOString();
    await markProfileCooldown(
      profile.name,
      {
        until,
        reason: classification.reason ?? "quota",
        matchedPattern: classification.matchedPattern,
        exitCode: result.code
      },
      root
    );

    if (index + 1 >= maxAttempts) {
      process.stderr.write(
        `[gemini-multi-auth] Profile "${profile.name}" hit ${classification.reason}; no more failover attempts configured.\n`
      );
      return result.code;
    }

    process.stderr.write(
      `[gemini-multi-auth] Profile "${profile.name}" hit ${classification.reason}; cooling down until ${until}. Trying next profile.\n`
    );
  }

  return lastExitCode;
}

export function classifyFailover(output: string, exitCode: number): FailoverClassification {
  if (exitCode === 0) return { shouldFailover: false };
  for (const pattern of QUOTA_PATTERNS) {
    const match = pattern.regex.exec(output);
    if (match) {
      return {
        shouldFailover: true,
        reason: pattern.reason,
        matchedPattern: match[0]
      };
    }
  }
  return { shouldFailover: false };
}

export function parseDuration(value: string): number {
  const match = /^(\d+)(ms|s|m|h|d)?$/i.exec(value.trim());
  if (!match) {
    throw new CliError(`Invalid duration "${value}". Use values like 30m, 2h, or 1d.`);
  }
  const amount = Number(match[1]);
  const unit = (match[2] ?? "m").toLowerCase();
  const multipliers: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000
  };
  return amount * multipliers[unit];
}

export function resolveCandidateNames(store: Store, explicitProfiles?: string[]): string[] {
  const names = explicitProfiles?.length ? explicitProfiles : store.failover.profiles;
  if (names.length === 0) {
    throw new CliError(
      "No fallback pool configured. Add profiles with `gemini-multi-auth fallback add personal work`, or pass `run-auto --profiles personal,work -- ...`."
    );
  }
  const missing = names.filter((name) => !store.profiles[name]);
  if (missing.length > 0) {
    throw new CliError(`Fallback profile(s) not found: ${missing.join(", ")}`);
  }
  return [...new Set(names)];
}

export function selectRunnableProfiles(
  store: Store,
  profileNames: string[],
  now = Date.now()
): { runnable: Profile[]; coolingDown: Array<{ profile: Profile; cooldown: FailoverCooldown }> } {
  const runnable: Profile[] = [];
  const coolingDown: Array<{ profile: Profile; cooldown: FailoverCooldown }> = [];

  for (const name of profileNames) {
    const profile = store.profiles[name];
    if (!profile) continue;
    const cooldown = store.failover.cooldowns[name];
    if (cooldown && Date.parse(cooldown.until) > now) {
      coolingDown.push({ profile, cooldown });
      continue;
    }
    runnable.push(profile);
  }

  return { runnable, coolingDown };
}

function formatAllCoolingDownMessage(
  coolingDown: Array<{ profile: Profile; cooldown: FailoverCooldown }>
): string {
  if (coolingDown.length === 0) return "No runnable fallback profiles are configured.";
  const lines = coolingDown.map(
    ({ profile, cooldown }) => `- ${profile.name}: ${cooldown.reason}, until ${cooldown.until}`
  );
  return `All fallback profiles are cooling down:\n${lines.join("\n")}\nClear cooldowns with \`gemini-multi-auth fallback reset\`.`;
}
