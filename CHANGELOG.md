# Changelog

## 0.2.0

- Added `fallback` commands to manage an explicit ordered failover pool.
- Added `run-auto` for command-level quota/rate/credit-aware profile failover.
- Added cooldown state so exhausted profiles are skipped temporarily.
- Added tests for failure classification, fallback pool handling, and fake
  Gemini process failover.

## 0.1.0

- Initial profile manager and forwarding wrapper.
- Isolated Gemini homes via `GEMINI_CLI_HOME`.
- Forced profile-local Gemini credential backend with `GEMINI_FORCE_FILE_STORAGE=true`.
- Google OAuth, Gemini API key, Vertex AI, Compute ADC, and gateway profiles.
- Project pins, active profile switching, status, doctor, and profile removal.
- Encrypted local vault for manager-stored API keys.
