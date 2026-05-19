#!/usr/bin/env node
import { Command } from "commander";
import { AuthTypeSchema } from "./auth-types.js";
import {
  envForApiKey,
  envForCompute,
  envForGateway,
  envForGoogle,
  envForVertex
} from "./env.js";
import { CliError, toErrorMessage } from "./errors.js";
import { formatProfileList, formatStatus } from "./format.js";
import { geminiVersion, launchGemini, normalizeGeminiArgs } from "./gemini.js";
import { managerRoot, normalizePathForStore } from "./paths.js";
import {
  addFailoverProfiles,
  clearFailoverCooldown,
  clearFailoverProfiles,
  loadStore,
  profileHome,
  removeFailoverProfile,
  removeProjectPin,
  removeProfile,
  resolveProfile,
  setActiveProfile,
  setFailoverProfiles,
  setProjectPin,
  upsertProfile
} from "./store.js";
import { parseDuration, runAuto } from "./failover.js";

const VERSION = "0.2.0";

async function main(argv = process.argv): Promise<void> {
  if (argv[2] === "run") {
    if (argv.slice(3).some((arg) => arg === "--help" || arg === "-h")) {
      printRunHelp();
      return;
    }
    await handleRun(argv.slice(3));
    return;
  }
  if (argv[2] === "run-auto") {
    if (argv.slice(3).some((arg) => arg === "--help" || arg === "-h")) {
      printRunAutoHelp();
      return;
    }
    await handleRunAuto(argv.slice(3));
    return;
  }

  const program = new Command();
  program
    .name("gemini-multi-auth")
    .description("Profile and authentication manager for the official Gemini CLI.")
    .version(VERSION);

  program
    .command("run [profile]")
    .description("Run the official Gemini CLI with a saved profile. Use `--` before Gemini flags.")
    .allowUnknownOption(true);

  program
    .command("run-auto")
    .description("Run a non-interactive Gemini command with quota-aware fallback. Use `--` before Gemini flags.")
    .allowUnknownOption(true);

  program
    .command("list")
    .description("List saved profiles.")
    .option("--json", "print machine-readable JSON")
    .action(async (options: { json?: boolean }) => {
      const store = await loadStore();
      if (options.json) {
        console.log(JSON.stringify(store, null, 2));
        return;
      }
      console.log(formatProfileList(store));
    });

  program
    .command("status")
    .description("Show active profile and project pin state.")
    .option("--json", "print machine-readable JSON")
    .action(async (options: { json?: boolean }) => {
      const root = managerRoot();
      const store = await loadStore(root);
      let resolved:
        | Awaited<ReturnType<typeof resolveProfile>>
        | undefined;
      try {
        resolved = await resolveProfile(undefined, process.cwd(), root);
      } catch {
        resolved = undefined;
      }

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              root,
              activeProfile: store.activeProfile,
              projectPins: store.projectPins,
              resolvedProfile: resolved?.profile,
              resolvedSource: resolved?.source
            },
            null,
            2
          )
        );
        return;
      }

      console.log(
        formatStatus({
          root,
          store,
          profile: resolved?.profile,
          source: resolved?.source
        })
      );
    });

  program
    .command("switch")
    .argument("<profile>", "profile name")
    .description("Set the global active profile.")
    .action(async (profileName: string) => {
      const profile = await setActiveProfile(profileName);
      console.log(`Active Gemini profile is now "${profile.name}".`);
    });

  program
    .command("remove")
    .argument("<profile>", "profile name")
    .description("Remove a profile, its project pins, and its encrypted vault entries.")
    .option("-y, --yes", "confirm removal without prompting")
    .action(async (profileName: string, options: { yes?: boolean }) => {
      if (!options.yes) {
        throw new CliError(`Refusing to remove "${profileName}" without confirmation. Re-run with --yes.`);
      }
      const profile = await removeProfile(profileName);
      console.log(`Removed Gemini profile "${profile.name}".`);
    });

  program
    .command("pin")
    .argument("<profile>", "profile name")
    .description("Pin a profile to the current project tree.")
    .option("--path <path>", "project path to pin", process.cwd())
    .action(async (profileName: string, options: { path: string }) => {
      const projectPath = normalizePathForStore(options.path);
      await setProjectPin(profileName, projectPath);
      console.log(`Pinned "${profileName}" to ${projectPath}.`);
    });

  program
    .command("unpin")
    .description("Remove a project pin.")
    .option("--path <path>", "project path to unpin", process.cwd())
    .action(async (options: { path: string }) => {
      const projectPath = normalizePathForStore(options.path);
      const existed = await removeProjectPin(projectPath);
      console.log(existed ? `Removed project pin for ${projectPath}.` : `No pin existed for ${projectPath}.`);
    });

  const fallback = program
    .command("fallback")
    .description("Manage the ordered profile pool used by run-auto.");

  fallback
    .command("add")
    .argument("<profiles...>", "profile names to append to the fallback pool")
    .description("Append profiles to the run-auto fallback pool.")
    .action(async (profiles: string[]) => {
      const pool = await addFailoverProfiles(profiles);
      console.log(`Fallback pool: ${pool.join(" -> ") || "none"}`);
    });

  fallback
    .command("set")
    .argument("<profiles...>", "ordered profile names for the fallback pool")
    .description("Replace the run-auto fallback pool.")
    .action(async (profiles: string[]) => {
      const pool = await setFailoverProfiles(profiles);
      console.log(`Fallback pool: ${pool.join(" -> ") || "none"}`);
    });

  fallback
    .command("remove")
    .argument("<profile>", "profile name to remove")
    .description("Remove a profile from the fallback pool and clear its cooldown.")
    .action(async (profile: string) => {
      const removed = await removeFailoverProfile(profile);
      console.log(removed ? `Removed "${profile}" from the fallback pool.` : `"${profile}" was not in the fallback pool.`);
    });

  fallback
    .command("clear")
    .description("Clear the fallback pool and cooldown state.")
    .action(async () => {
      await clearFailoverProfiles();
      console.log("Cleared fallback pool and cooldowns.");
    });

  fallback
    .command("reset")
    .argument("[profile]", "optional profile name")
    .description("Clear cooldowns for one profile, or all profiles.")
    .action(async (profile?: string) => {
      await clearFailoverCooldown(profile);
      console.log(profile ? `Cleared cooldown for "${profile}".` : "Cleared all fallback cooldowns.");
    });

  fallback
    .command("list")
    .description("Show fallback pool and cooldown state.")
    .action(async () => {
      const store = await loadStore();
      console.log(`Fallback pool: ${store.failover.profiles.length ? store.failover.profiles.join(" -> ") : "none"}`);
      const cooldowns = Object.entries(store.failover.cooldowns)
        .filter(([, cooldown]) => Date.parse(cooldown.until) > Date.now())
        .sort(([a], [b]) => a.localeCompare(b));
      if (cooldowns.length === 0) {
        console.log("Cooldowns: none");
        return;
      }
      console.log("Cooldowns:");
      for (const [profile, cooldown] of cooldowns) {
        console.log(`- ${profile}: ${cooldown.reason}, until ${cooldown.until}`);
      }
    });

  const add = program.command("add").description("Add or update a profile.");

  add
    .command("google")
    .requiredOption("--name <name>", "profile name")
    .option("--project <project>", "Google Cloud project for Workspace or Code Assist accounts")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .option("--login", "launch Gemini after creating the profile")
    .option("--manual, --no-browser", "launch Gemini with NO_BROWSER=true for copy-paste authentication")
    .description("Create a Google OAuth profile.")
    .action(async (options: { name: string; project?: string; force?: boolean; switch?: boolean; login?: boolean; manual?: boolean }) => {
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "oauth-personal",
          env: envForGoogle(options.project)
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved Google OAuth profile "${profile.name}".`);
      if (options.login) {
        console.log(
          options.manual
            ? "Launching official Gemini CLI for manual Google sign-in..."
            : "Launching official Gemini CLI for Google sign-in..."
        );
        process.exitCode = await launchGemini({
          profileName: profile.name,
          extraEnv: options.manual ? { NO_BROWSER: "true" } : undefined
        });
      }
    });

  add
    .command("api-key")
    .requiredOption("--name <name>", "profile name")
    .option("--key-stdin", "read Gemini API key from stdin and store it in the encrypted local vault")
    .option("--key-env <name>", "read Gemini API key from an environment variable and store it in the encrypted local vault")
    .option("--key <key>", "unsafe: read Gemini API key from this command line argument")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .description("Create a Gemini API key profile with a manager-encrypted key.")
    .action(async (options: { name: string; key?: string; keyStdin?: boolean; keyEnv?: string; force?: boolean; switch?: boolean }) => {
      const apiKey = await resolveSecretValue({
        label: "Gemini API key",
        value: options.key,
        stdin: options.keyStdin,
        envName: options.keyEnv
      });
      if (!apiKey) {
        throw new CliError(
          "Missing API key. Prefer `gemini-multi-auth login api-key --name ai-studio` for Gemini-managed storage, or pass --key-stdin / --key-env for manager vault storage."
        );
      }
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "gemini-api-key",
          secretEnv: envForApiKey(apiKey)
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved Gemini API key profile "${profile.name}" using the encrypted local vault.`);
    });

  add
    .command("vertex")
    .requiredOption("--name <name>", "profile name")
    .option("--project <project>", "Google Cloud project ID")
    .option("--location <location>", "Vertex AI location, for example us-central1")
    .option("--google-api-key <key>", "unsafe: Google Cloud API key for Vertex express mode")
    .option("--google-api-key-stdin", "read Vertex API key from stdin and store it in the encrypted local vault")
    .option("--google-api-key-env <name>", "read Vertex API key from an environment variable and store it in the encrypted local vault")
    .option("--credentials <path>", "service account JSON key path")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .description("Create a Vertex AI profile.")
    .action(async (options: {
      name: string;
      project?: string;
      location?: string;
      googleApiKey?: string;
      googleApiKeyStdin?: boolean;
      googleApiKeyEnv?: string;
      credentials?: string;
      force?: boolean;
      switch?: boolean;
    }) => {
      const googleApiKey = await resolveSecretValue({
        label: "Vertex API key",
        value: options.googleApiKey,
        stdin: options.googleApiKeyStdin,
        envName: options.googleApiKeyEnv
      });
      if (!googleApiKey && (!options.project || !options.location)) {
        throw new CliError("Vertex profiles need --project and --location, or --google-api-key for express mode.");
      }
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "vertex-ai",
          env: envForVertex({
            project: options.project,
            location: options.location,
            credentials: options.credentials ? normalizePathForStore(options.credentials) : undefined
          }),
          secretEnv: googleApiKey ? { GOOGLE_API_KEY: googleApiKey } : undefined
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved Vertex AI profile "${profile.name}".`);
    });

  add
    .command("compute")
    .requiredOption("--name <name>", "profile name")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .description("Create a Compute ADC profile.")
    .action(async (options: { name: string; force?: boolean; switch?: boolean }) => {
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "compute-default-credentials",
          env: envForCompute()
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved Compute ADC profile "${profile.name}".`);
    });

  add
    .command("gateway")
    .requiredOption("--name <name>", "profile name")
    .requiredOption("--base-url <url>", "custom Gemini-compatible gateway base URL")
    .option("--api-key <key>", "unsafe: API key for the gateway")
    .option("--api-key-stdin", "read gateway API key from stdin and store it in the encrypted local vault")
    .option("--api-key-env <name>", "read gateway API key from an environment variable and store it in the encrypted local vault")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .description("Create a custom gateway profile.")
    .action(async (options: { name: string; baseUrl: string; apiKey?: string; apiKeyStdin?: boolean; apiKeyEnv?: string; force?: boolean; switch?: boolean }) => {
      const apiKey = await resolveSecretValue({
        label: "gateway API key",
        value: options.apiKey,
        stdin: options.apiKeyStdin,
        envName: options.apiKeyEnv
      });
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "gateway",
          env: envForGateway({
            baseUrl: options.baseUrl
          }),
          secretEnv: apiKey ? { GEMINI_API_KEY: apiKey } : undefined
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved gateway profile "${profile.name}".`);
    });

  const login = program.command("login").description("Create a profile and launch an official login flow.");

  login
    .command("google")
    .requiredOption("--name <name>", "profile name")
    .option("--project <project>", "Google Cloud project for Workspace or Code Assist accounts")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .option("--no-launch", "create the profile without launching Gemini")
    .option("--manual, --no-browser", "launch Gemini with NO_BROWSER=true for copy-paste authentication")
    .description("Create a Google OAuth profile and launch Gemini sign-in.")
    .action(async (options: { name: string; project?: string; force?: boolean; switch?: boolean; launch?: boolean; manual?: boolean }) => {
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "oauth-personal",
          env: envForGoogle(options.project)
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved Google OAuth profile "${profile.name}".`);
      if (options.launch !== false) {
        console.log(
          options.manual
            ? "Launching official Gemini CLI for manual Google sign-in..."
            : "Launching official Gemini CLI for Google sign-in..."
        );
        process.exitCode = await launchGemini({
          profileName: profile.name,
          extraEnv: options.manual ? { NO_BROWSER: "true" } : undefined
        });
      }
    });

  login
    .command("api-key")
    .requiredOption("--name <name>", "profile name")
    .option("--force", "replace profile configuration if it already exists")
    .option("--no-switch", "leave the active profile unchanged")
    .option("--no-launch", "create the profile without launching Gemini")
    .description("Create a Gemini API key profile and let official Gemini prompt for the key.")
    .action(async (options: { name: string; force?: boolean; switch?: boolean; launch?: boolean }) => {
      const profile = await upsertProfile(
        {
          name: options.name,
          authType: "gemini-api-key"
        },
        { force: options.force, setActive: options.switch }
      );
      console.log(`Saved Gemini API key profile "${profile.name}".`);
      if (options.launch !== false) {
        console.log("Launching official Gemini CLI so it can store the API key in this profile.");
        process.exitCode = await launchGemini({ profileName: profile.name });
      }
    });

  program
    .command("doctor")
    .description("Check local wiring and saved profiles.")
    .action(async () => {
      const root = managerRoot();
      const version = geminiVersion();
      const store = await loadStore(root);
      console.log(`Store: ${root}`);
      console.log(`Official gemini: ${version.ok ? version.output || "found" : `not found (${version.output})`}`);
      console.log(`Profiles: ${Object.keys(store.profiles).length}`);
      console.log(`Active profile: ${store.activeProfile ?? "none"}`);
      for (const profile of Object.values(store.profiles).sort((a, b) => a.name.localeCompare(b.name))) {
        const parsedAuth = AuthTypeSchema.safeParse(profile.authType);
        console.log(`- ${profile.name}: ${parsedAuth.success ? profile.authType : "invalid auth"} at ${profileHome(profile, root)}`);
      }
    });

  program.showHelpAfterError();
  await program.parseAsync(argv);
}

async function handleRun(args: string[]): Promise<void> {
  const store = await loadStore();
  let rest = args;
  let profileName: string | undefined;

  if (rest[0] && rest[0] !== "--" && !rest[0].startsWith("-")) {
    profileName = rest[0];
    rest = rest.slice(1);
  }

  const geminiArgs = normalizeGeminiArgs(rest);
  process.exitCode = await launchGemini({ profileName, args: geminiArgs });
}

async function handleRunAuto(args: string[]): Promise<void> {
  const parsed = parseRunAutoArgs(args);
  process.exitCode = await runAuto(parsed);
}

function parseRunAutoArgs(args: string[]): {
  profiles?: string[];
  args: string[];
  cooldownMs?: number;
  maxAttempts?: number;
} {
  const options: {
    profiles?: string[];
    args: string[];
    cooldownMs?: number;
    maxAttempts?: number;
  } = { args: [] };

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--") {
      options.args = args.slice(index + 1);
      return options;
    }
    if (arg === "--profiles") {
      const value = args[++index];
      if (!value) throw new CliError("--profiles requires a comma-separated value.");
      options.profiles = value.split(",").map((name) => name.trim()).filter(Boolean);
      continue;
    }
    if (arg.startsWith("--profiles=")) {
      options.profiles = arg.slice("--profiles=".length).split(",").map((name) => name.trim()).filter(Boolean);
      continue;
    }
    if (arg === "--cooldown") {
      const value = args[++index];
      if (!value) throw new CliError("--cooldown requires a duration like 30m or 2h.");
      options.cooldownMs = parseDuration(value);
      continue;
    }
    if (arg.startsWith("--cooldown=")) {
      options.cooldownMs = parseDuration(arg.slice("--cooldown=".length));
      continue;
    }
    if (arg === "--max-attempts") {
      const value = args[++index];
      if (!value) throw new CliError("--max-attempts requires a number.");
      options.maxAttempts = parsePositiveInteger(value, "--max-attempts");
      continue;
    }
    if (arg.startsWith("--max-attempts=")) {
      options.maxAttempts = parsePositiveInteger(arg.slice("--max-attempts=".length), "--max-attempts");
      continue;
    }

    options.args = args.slice(index);
    return options;
  }

  return options;
}

function parsePositiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new CliError(`${label} must be a positive integer.`);
  }
  return parsed;
}

function printRunHelp(): void {
  console.log(`Usage: gemini-multi-auth run [profile] -- [gemini args...]

Run the official Gemini CLI with a saved profile.

Examples:
  gemini-multi-auth run -- -p "Say hello"
  gemini-multi-auth run personal -- -p "Explain this repo"
`);
}

function printRunAutoHelp(): void {
  console.log(`Usage: gemini-multi-auth run-auto [options] -- [gemini args...]

Run a non-interactive Gemini command with quota-aware profile failover.

Options:
  --profiles <a,b>       Comma-separated profiles for this run
  --cooldown <duration>  Cooldown after quota-like failure (default: 1h)
  --max-attempts <n>     Maximum profiles to try
  -h, --help             Display help

Examples:
  gemini-multi-auth fallback set personal work
  gemini-multi-auth run-auto -- -p "Say hello"
  gemini-multi-auth run-auto --profiles personal,work --cooldown 2h -- -p "Write tests"

Notes:
  run-auto retries only after detected quota/rate/credit-style failures.
  It does not switch accounts inside an already-running Gemini TUI session.
`);
}

main().catch((error: unknown) => {
  const message = toErrorMessage(error);
  console.error(error instanceof CliError ? message : `Unexpected error: ${message}`);
  process.exitCode = error instanceof CliError ? error.exitCode : 1;
});

async function resolveSecretValue(options: {
  label: string;
  value?: string;
  stdin?: boolean;
  envName?: string;
}): Promise<string | undefined> {
  const sources = [options.value !== undefined, options.stdin === true, options.envName !== undefined].filter(Boolean).length;
  if (sources > 1) {
    throw new CliError(`Choose only one source for ${options.label}: direct argument, stdin, or environment variable.`);
  }

  if (options.value !== undefined) {
    console.warn(`Warning: passing ${options.label} as a command argument can expose it in shell history and process lists. Prefer --key-stdin or --key-env.`);
    return options.value.trim();
  }

  if (options.envName) {
    const value = process.env[options.envName];
    if (!value) throw new CliError(`Environment variable ${options.envName} is not set.`);
    return value.trim();
  }

  if (options.stdin) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    const value = Buffer.concat(chunks).toString("utf8").trim();
    if (!value) throw new CliError(`No ${options.label} was read from stdin.`);
    return value;
  }

  return undefined;
}
