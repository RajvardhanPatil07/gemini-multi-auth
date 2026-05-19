# gemini-multi-auth

`gemini-multi-auth` is a profile and authentication manager for the official
Gemini CLI. It keeps the official `gemini` command untouched and provides a
separate manager plus an optional forwarding wrapper.

It is designed for normal profile switching: personal Google login, work Google
login, AI Studio API keys, Vertex AI projects, and custom gateway profiles. It
is not a quota-bypass or account-abuse tool.

## Install

```bash
npm install -g gemini-multi-auth
```

For local development in this repository:

```bash
npm install
npm run build
npm link
```

You also need the official Gemini CLI on your PATH:

```bash
npm install -g @google/gemini-cli
gemini --version
```

## Quick Start

Create a Google OAuth profile and launch the official login flow:

```bash
gemini-multi-auth login google --name personal
```

If Gemini reports that authentication consent could not be obtained, use the
manual copy-paste flow:

```bash
gemini-multi-auth login google --name personal --force --manual
```

Create an AI Studio API key profile:

```bash
gemini-multi-auth login api-key --name ai-studio
```

Or, for automation, store a key in the manager's encrypted local vault:

```bash
printf '%s' "$GEMINI_API_KEY" | gemini-multi-auth add api-key --name ai-studio --key-stdin
```

Create a Vertex AI profile:

```bash
gemini-multi-auth add vertex --name work \
  --project my-project \
  --location us-central1
```

Switch active profile:

```bash
gemini-multi-auth switch personal
```

Run Gemini through the active profile:

```bash
gemini-multi-auth run -- -p "Explain this repository"
```

Or use the forwarding wrapper:

```bash
gemini-multi-auth-gemini -p "Explain this repository"
```

## Quota-Aware Failover

`run-auto` retries a non-interactive Gemini command with the next profile in an
explicit fallback pool when the previous profile exits with a quota, rate-limit,
or credits-style error.

Create profiles first:

```bash
gemini-multi-auth login google --name personal
gemini-multi-auth login google --name work
```

Configure the ordered fallback pool:

```bash
gemini-multi-auth fallback set personal work
gemini-multi-auth fallback list
```

Run a command with automatic failover:

```bash
gemini-multi-auth run-auto -- -p "Explain this repository"
```

If `personal` exits with a detected quota/rate/credit failure, it is placed on
cooldown and the same command is retried with `work`.

Useful options:

```bash
gemini-multi-auth run-auto --cooldown 2h -- -p "Write tests"
gemini-multi-auth run-auto --profiles personal,work -- -p "Review this file"
gemini-multi-auth run-auto --max-attempts 2 -- -p "Summarize this repo"
gemini-multi-auth fallback reset personal
gemini-multi-auth fallback reset
```

This is command-level failover. It does not swap accounts inside an already
running interactive Gemini TUI session, because Gemini loads auth when the
process starts.

## Commands

```bash
gemini-multi-auth list
gemini-multi-auth status
gemini-multi-auth switch <profile>
gemini-multi-auth remove <profile> --yes
gemini-multi-auth pin <profile>
gemini-multi-auth unpin
gemini-multi-auth fallback set <profile...>
gemini-multi-auth fallback list
gemini-multi-auth fallback reset [profile]
gemini-multi-auth run [profile] -- [gemini args...]
gemini-multi-auth run-auto [--profiles a,b] [--cooldown 1h] -- [gemini args...]
gemini-multi-auth doctor
```

## Troubleshooting Google Login

If you see:

```text
Authentication consent could not be obtained.
Please run Gemini CLI in an interactive terminal to authenticate, or use NO_BROWSER=true for manual authentication.
```

Retry from a real interactive terminal with:

```bash
gemini-multi-auth login google --name personal --force --manual
```

The `--manual` flag launches the official Gemini CLI with `NO_BROWSER=true`.
Gemini will show a user-code flow that you can complete in your browser.

## How Isolation Works

Every profile gets its own Gemini home directory:

```text
~/.gemini-multi-auth/profiles/<profile-dir>/home/.gemini/
```

When launching Gemini, the wrapper sets:

```bash
GEMINI_CLI_HOME=<profile home>
GEMINI_FORCE_FILE_STORAGE=true
```

This makes Gemini use profile-local settings and encrypted file credentials
instead of sharing one native keychain account slot across profiles.

## Storage And Secrets

Default manager storage:

```text
~/.gemini-multi-auth/
```

Override it with:

```bash
GEMINI_MULTI_AUTH_HOME=/path/to/store gemini-multi-auth status
```

Profile metadata is stored in `profiles.json`. Non-sensitive runtime settings
are written to profile-local `.gemini/.env` files.

Known API-key env vars such as `GEMINI_API_KEY` and `GOOGLE_API_KEY` are refused
in plaintext profile config. When you use `--key-stdin`, `--key-env`,
`--google-api-key-stdin`, or `--api-key-stdin`, the secret is stored in
`secrets.json` using AES-256-GCM with a local machine/user-derived key and
owner-only file permissions where the operating system supports them.

The safest interactive path is still to let the official Gemini CLI store its
own credentials inside the isolated profile home:

```bash
gemini-multi-auth login google --name personal
gemini-multi-auth login api-key --name ai-studio
```

## Safety Note

This tool is for explicit local profile management, not for bypassing service
limits. You are responsible for Gemini CLI, Google, API key, and Vertex AI terms
and quota compliance.

`run-auto` is intended for authorized profiles/projects you control. It is
transparent about each attempted profile, records cooldowns, and only retries on
detected quota/rate/credit-style failures.

Read [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) before relying on this for
shared or regulated machines.

## Development

```bash
npm ci
npm run check
npm run build
npm run pack:dry
```

The package intentionally does not publish a binary named `gemini`.
