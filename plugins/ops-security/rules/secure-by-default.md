---
trigger: always_on
description: Secure-by-default coding baseline applied to every change while ops-security is installed.
---

<!-- Generated from templates/_shared/standards/secure-by-default.md by scripts/sync-standards.ts. -->

# Secure by default

- Treat every input from users, files, the network, tools and model output as untrusted: validate it at the boundary and encode it for the sink (SQL parameters, argument arrays instead of shells, HTML escaping, path normalization within an allowed root).
- Check authorization on the server for every action and object, not just authentication. Deny by default.
- Never write secrets, tokens or credentials into code, config, logs, tests or error messages. Read them from the environment or a secret manager.
- Keep personal data out of the repository: real people's emails, names, phone numbers and account or tenant IDs don't go into code, fixtures or examples. Use placeholders.
- Use vetted crypto (TLS verification on, SHA-256+ for integrity, a password KDF for passwords, CSPRNG for tokens) and safe parsers (no unsafe deserialization).
- Pin every third-party ref to an immutable id, on a current stable release. A registry package is an exact version, or a version inherited from a pinned bill of materials, with a committed lockfile and a frozen install. Python may use a lower bound when `uv.lock` is committed and CI runs `uv sync --locked`. A GitHub Action, git dependency or container base image is a full commit SHA or an image digest, with the version tag written beside it. No `latest`, branch, snapshot or npm range (`^`, `~`, `*`). `runs-on: ubuntu-latest` stays, because GitHub retires concrete runner images. A runtime floor (`engines`, `requires-python`) may be a lower bound. Publishing a `:latest` tag of an image you build is for consumers; a build you run does not pull one. Bumps are reviewed pull requests.
- Minimize dependencies, CI permissions and container privileges.
- When a turn changes code, the ops-security stop hook asks for a `security-review`. Do it properly and briefly. Don't skip it, and don't review work you didn't change.
