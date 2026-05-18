# Contributing

Thanks for helping make this safer and more useful.

## Local Setup

```bash
npm ci
npm run check
npm run build
```

You should also have the official Gemini CLI installed for manual smoke tests:

```bash
npm install -g @google/gemini-cli
gemini --version
```

## Pull Request Expectations

- Keep the official `gemini` binary untouched.
- Do not add automatic account rotation intended to evade quotas.
- Do not write API keys or OAuth tokens to plaintext profile files.
- Add tests for profile resolution, storage, and secret-handling changes.
- Update docs when command behavior changes.

## Manual Smoke Test

Use a temporary store so your real profiles are untouched:

```bash
tmp="$(mktemp -d)"
GEMINI_MULTI_AUTH_HOME="$tmp" npm run build
GEMINI_MULTI_AUTH_HOME="$tmp" node dist/main.js add api-key --name test --key-env GEMINI_API_KEY
GEMINI_MULTI_AUTH_HOME="$tmp" node dist/main.js status
rm -rf "$tmp"
```
