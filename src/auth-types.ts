import { z } from "zod";

export const AuthTypeSchema = z.enum([
  "oauth-personal",
  "gemini-api-key",
  "vertex-ai",
  "compute-default-credentials",
  "gateway"
]);

export type AuthType = z.infer<typeof AuthTypeSchema>;

export const AUTH_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_PROJECT_ID",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_GENAI_USE_GCA",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_GEMINI_BASE_URL",
  "GEMINI_CLI_USE_COMPUTE_ADC",
  "GEMINI_DEFAULT_AUTH_TYPE"
] as const;

export function authTypeLabel(authType: AuthType): string {
  switch (authType) {
    case "oauth-personal":
      return "Google OAuth";
    case "gemini-api-key":
      return "Gemini API key";
    case "vertex-ai":
      return "Vertex AI";
    case "compute-default-credentials":
      return "Compute ADC";
    case "gateway":
      return "Gateway";
  }
}

export function redactEnvValue(key: string, value: string): string {
  if (!value) return "";
  if (
    key.includes("KEY") ||
    key.includes("TOKEN") ||
    key.includes("CREDENTIAL") ||
    key === "GOOGLE_APPLICATION_CREDENTIALS"
  ) {
    if (value.length <= 8) return "***";
    return `${value.slice(0, 4)}...${value.slice(-4)}`;
  }
  return value;
}
