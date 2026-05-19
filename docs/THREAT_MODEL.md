# Threat Model

## Goals

- Keep the official Gemini CLI command untouched.
- Isolate local Gemini auth/config state by profile.
- Avoid plaintext storage of API keys in manager profile files.
- Make active profile and project pin state visible and recoverable.
- Provide transparent command-level failover for authorized profiles when a
  command hits a quota/rate/credit failure.

## Non-Goals

- Quota bypassing or automated account abuse.
- Enterprise-grade multi-user secret management.
- Protection from a fully compromised local OS user account.
- Circumventing Gemini CLI, Google, AI Studio, or Vertex AI policy controls.
- Hidden or continuous rotation designed to evade provider limits.

## Protected Data

- Profile metadata in `profiles.json`
- Manager-stored API keys in `secrets.json`
- Official Gemini credentials inside each profile-local Gemini home

## Main Risks

### Same-user process inspection

Vault secrets are passed to Gemini as environment variables at runtime. Another
process running as the same OS user may be able to inspect child process
environment data on some platforms.

### Local encrypted vault limits

The manager vault uses AES-256-GCM and a machine/user-derived key. This prevents
accidental plaintext storage, but it is not equivalent to hardware-backed
keychain storage.

### Shell history

Passing secrets as command arguments can leak through shell history and process
lists. Prefer `--key-stdin` or `--key-env`.

### Service account files

Vertex AI service account JSON files are not copied into the vault. The profile
stores only the path. Users must protect the underlying file.

## Safer Defaults

- `GEMINI_API_KEY` and `GOOGLE_API_KEY` are refused in plaintext profile config.
- Profile directories and store files are created with owner-only permissions
  where the operating system honors POSIX modes.
- The wrapper never overwrites or shadows the official `gemini` binary.
- `run-auto` requires an explicit fallback pool or explicit `--profiles` list,
  logs each attempted profile, and records cooldowns after quota-like failures.
