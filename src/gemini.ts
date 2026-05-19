import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { buildGeminiEnv } from "./env.js";
import { CliError } from "./errors.js";
import { managerRoot } from "./paths.js";
import { resolveProfile } from "./store.js";
import { loadProfileSecretEnv } from "./vault.js";

export interface LaunchOptions {
  profileName?: string;
  args?: string[];
  cwd?: string;
  root?: string;
  extraEnv?: NodeJS.ProcessEnv;
}

export interface RunProfileResult {
  code: number;
  signal: NodeJS.Signals | null;
  output: string;
}

export async function launchGemini(options: LaunchOptions = {}): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const root = options.root ?? managerRoot();
  const { profile } = await resolveProfile(options.profileName, cwd, root);
  const secretEnv = await loadProfileSecretEnv(root, profile);
  const env = {
    ...buildGeminiEnv(profile, root, process.env, secretEnv),
    ...(options.extraEnv ?? {})
  };
  const child = spawn("gemini", options.args ?? [], {
    cwd,
    env,
    stdio: "inherit",
    shell: false
  });

  const result = await new Promise<
    | { type: "exit"; code: number | null; signal: NodeJS.Signals | null }
    | { type: "error"; error: Error }
  >((resolve) => {
    child.once("error", (error) => {
      resolve({ type: "error", error });
    });
    child.once("exit", (code, signal) => {
      resolve({ type: "exit", code, signal });
    });
  });

  if (result.type === "error") {
    if ((result.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CliError(
        "Could not find the official `gemini` command on PATH. Install it with `npm install -g @google/gemini-cli`."
      );
    }
    throw result.error;
  }

  if (result.signal) return 128 + signalToNumber(result.signal);
  return result.code ?? 1;
}

export async function runGeminiForProfile(options: LaunchOptions & { profileName: string }): Promise<RunProfileResult> {
  const cwd = options.cwd ?? process.cwd();
  const root = options.root ?? managerRoot();
  const { profile } = await resolveProfile(options.profileName, cwd, root);
  const secretEnv = await loadProfileSecretEnv(root, profile);
  const env = {
    ...buildGeminiEnv(profile, root, process.env, secretEnv),
    ...(options.extraEnv ?? {})
  };
  const child = spawn("gemini", options.args ?? [], {
    cwd,
    env,
    stdio: ["inherit", "pipe", "pipe"],
    shell: false
  });

  let output = "";
  const append = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    output += text;
    if (output.length > 120_000) output = output.slice(-120_000);
    return text;
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    process.stdout.write(append(chunk));
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(append(chunk));
  });

  const result = await new Promise<
    | { type: "exit"; code: number | null; signal: NodeJS.Signals | null }
    | { type: "error"; error: Error }
  >((resolve) => {
    child.once("error", (error) => {
      resolve({ type: "error", error });
    });
    child.once("exit", (code, signal) => {
      resolve({ type: "exit", code, signal });
    });
  });

  if (result.type === "error") {
    if ((result.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CliError(
        "Could not find the official `gemini` command on PATH. Install it with `npm install -g @google/gemini-cli`."
      );
    }
    throw result.error;
  }

  const code = result.signal ? 128 + signalToNumber(result.signal) : result.code ?? 1;
  return {
    code,
    signal: result.signal,
    output
  };
}

export function geminiVersion(): { ok: boolean; output: string } {
  const result = spawnSync("gemini", ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });

  if (result.error) {
    return { ok: false, output: result.error.message };
  }

  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return {
    ok: result.status === 0,
    output
  };
}

export function commandForDisplay(profileHomePath: string, args: string[] = []): string {
  const envPrefix = `GEMINI_CLI_HOME=${shellQuote(profileHomePath)} GEMINI_FORCE_FILE_STORAGE=true`;
  const command = ["gemini", ...args].map(shellQuote).join(" ");
  return `${envPrefix} ${command}`;
}

function signalToNumber(signal: NodeJS.Signals): number {
  const match = /^SIG([A-Z]+)$/.exec(signal);
  if (!match) return 1;
  const signals: Record<string, number> = {
    HUP: 1,
    INT: 2,
    QUIT: 3,
    ILL: 4,
    TRAP: 5,
    ABRT: 6,
    BUS: 7,
    FPE: 8,
    KILL: 9,
    USR1: 10,
    SEGV: 11,
    USR2: 12,
    PIPE: 13,
    ALRM: 14,
    TERM: 15
  };
  return signals[match[1]] ?? 1;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@=-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function normalizeGeminiArgs(args: string[]): string[] {
  return args[0] === "--" ? args.slice(1) : args;
}

export function maybeResolveGeminiPathFromPathEnv(pathEnv = process.env["PATH"] ?? ""): string[] {
  return pathEnv.split(path.delimiter).filter(Boolean);
}
