# Architecture

`gemini-multi-auth` has two binaries:

- `gemini-multi-auth`: profile manager
- `gemini-multi-auth-gemini`: forwarding wrapper for the official `gemini`

It intentionally does not provide a binary named `gemini`.

## Profile Isolation

Each profile receives its own Gemini home:

```text
~/.gemini-multi-auth/profiles/<profile-dir>/home/.gemini/
```

When launching Gemini, the wrapper sets:

```bash
GEMINI_CLI_HOME=<profile home>
GEMINI_FORCE_FILE_STORAGE=true
GEMINI_DEFAULT_AUTH_TYPE=<profile auth type>
```

`GEMINI_FORCE_FILE_STORAGE=true` avoids a single native keychain slot being
shared across every profile. Gemini stores its own OAuth/API-key credentials in
the isolated profile home.

## Manager Storage

```text
~/.gemini-multi-auth/
  profiles.json
  secrets.json
  profiles/
    <profile-dir>/
      home/.gemini/settings.json
      home/.gemini/.env
```

`profiles.json` stores profile metadata, auth type, active profile, and project
pins. `.env` files store non-sensitive profile-local env vars.

API keys that the manager stores directly are encrypted in `secrets.json`.

## Secret Flow

Preferred interactive flows:

```bash
gemini-multi-auth login google --name personal
gemini-multi-auth login api-key --name ai-studio
```

Automation flows:

```bash
printf '%s' "$GEMINI_API_KEY" | gemini-multi-auth add api-key --name ci --key-stdin
```

At launch time, vault secrets are decrypted in memory and injected only into the
child Gemini process environment.

## Failover Flow

`run-auto` is a separate command path from the normal wrapper.

```text
fallback pool -> profile A -> quota/rate/credit failure -> cooldown profile A
              -> profile B -> same Gemini command
```

The command captures stdout/stderr while still streaming it to the terminal. If
the child process exits non-zero and the captured text matches known quota,
rate-limit, or credits patterns, the profile is marked as cooling down in
`profiles.json` and the next profile is tried.

Failover is intentionally command-level. It does not mutate auth for an already
running Gemini TUI process.
