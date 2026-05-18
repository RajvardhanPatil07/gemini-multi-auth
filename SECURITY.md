# Security Policy

## Supported Versions

Security fixes are accepted on the default branch until the first stable release
policy is published.

## Reporting A Vulnerability

Please do not open a public issue for credential exposure, auth bypasses, or
secret-handling bugs.

Email the maintainer privately, or use GitHub private vulnerability reporting if
it is enabled for the repository.

Include:

- affected version or commit
- operating system
- reproduction steps
- whether credentials, profile data, or local vault data are exposed

## Security Boundaries

`gemini-multi-auth` is a local profile manager. It does not provide a hardened
multi-user secret store.

The local encrypted vault protects against accidental plaintext storage and
casual file inspection. A process running as the same OS user may still be able
to inspect process environments, read unlocked files, or derive local encryption
keys. Do not use this as your only control on shared or regulated machines.
