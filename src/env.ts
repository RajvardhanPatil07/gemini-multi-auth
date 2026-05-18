import { AUTH_ENV_KEYS, type AuthType } from "./auth-types.js";
import { profileHome, type Profile } from "./store.js";

export function buildGeminiEnv(
  profile: Profile,
  root: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
  secretEnv: Record<string, string> = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };

  for (const key of AUTH_ENV_KEYS) {
    delete env[key];
  }

  env["GEMINI_CLI_HOME"] = profileHome(profile, root);
  env["GEMINI_FORCE_FILE_STORAGE"] = "true";
  env["GEMINI_DEFAULT_AUTH_TYPE"] = profile.authType;

  for (const [key, value] of Object.entries(profile.env)) {
    env[key] = value;
  }

  for (const [key, value] of Object.entries(secretEnv)) {
    env[key] = value;
  }

  return env;
}

export function envForGoogle(project?: string): Record<string, string> {
  return dropUndefined({
    GOOGLE_GENAI_USE_GCA: "true",
    GOOGLE_CLOUD_PROJECT: project
  });
}

export function envForApiKey(apiKey: string): Record<string, string> {
  return {
    GEMINI_API_KEY: apiKey
  };
}

export function envForVertex(options: {
  project?: string;
  location?: string;
  googleApiKey?: string;
  credentials?: string;
}): Record<string, string> {
  return dropUndefined({
    GOOGLE_GENAI_USE_VERTEXAI: "true",
    GOOGLE_CLOUD_PROJECT: options.project,
    GOOGLE_CLOUD_LOCATION: options.location,
    GOOGLE_API_KEY: options.googleApiKey,
    GOOGLE_APPLICATION_CREDENTIALS: options.credentials
  });
}

export function envForCompute(): Record<string, string> {
  return {
    GEMINI_CLI_USE_COMPUTE_ADC: "true"
  };
}

export function envForGateway(options: {
  baseUrl: string;
}): Record<string, string> {
  return dropUndefined({
    GOOGLE_GEMINI_BASE_URL: options.baseUrl
  });
}

export function inferAuthEnv(authType: AuthType, env: Record<string, string>): Record<string, string> {
  switch (authType) {
    case "oauth-personal":
      return { GOOGLE_GENAI_USE_GCA: "true", ...env };
    case "vertex-ai":
      return { GOOGLE_GENAI_USE_VERTEXAI: "true", ...env };
    case "compute-default-credentials":
      return { GEMINI_CLI_USE_COMPUTE_ADC: "true", ...env };
    case "gemini-api-key":
    case "gateway":
      return env;
  }
}

function dropUndefined(record: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
}
