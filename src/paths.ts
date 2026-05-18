import os from "node:os";
import path from "node:path";

export function managerRoot(): string {
  return expandHome(
    process.env["GEMINI_MULTI_AUTH_HOME"] ??
      path.join(os.homedir(), ".gemini-multi-auth")
  );
}

export function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function normalizePathForStore(input: string): string {
  return path.resolve(expandHome(input));
}
