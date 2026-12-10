---
name: zenodo-archival
description: >-
  Archive research artifacts and mint DOIs on Zenodo (zenodo.org or sandbox.zenodo.org)
  via ops-zenodo MCP tools: check token readiness, create/update draft depositions,
  upload files safely, publish immutable DOIs, and handle rate limits or WAF 403 blocks.
---

# Zenodo archival

`ops-zenodo` calls the Zenodo Deposit REST API over HTTPS (`zenodo.org` or `sandbox.zenodo.org`) using native Node `fetch()` with serialized 1,500 ms inter-request spacing, `X-RateLimit-*` / `429 Retry-After` / `502-504` backoff, and zero-retry fail-fast handling if Zenodo's WAF returns an HTML `403` block.

Never paste `ZENODO_TOKEN` or `ZENODO_SANDBOX_TOKEN` into chat, shell arguments, or files.

## Environment variables

- `ZENODO_TOKEN`: personal access token for `https://zenodo.org` (and fallback for sandbox when `ZENODO_SANDBOX_TOKEN` is unset).
- `ZENODO_SANDBOX_TOKEN`: optional personal access token preferred when `sandbox: true` (`https://sandbox.zenodo.org`).

Check readiness without exposing secrets via `zenodo_status` (`{ ready, target, tokenSource }`).

## Standard archival workflow

1. **Verify token:** call `zenodo_status` (pass `sandbox: true` to test on `sandbox.zenodo.org` first).
2. **Create or locate draft:** call `zenodo_deposition_list` / `zenodo_deposition_get` or create a new draft with `zenodo_deposition_create` (or `zenodo_deposition_newversion` for a new version of a published record).
3. **Upload files:** pass `links.bucket` from the deposition response as `bucketUrl` and an absolute `filePath` (<= 50 MB, within `providers.zenodo.scope.allowedRoots` if configured, never under `~/.ops/`) to `zenodo_file_upload`.
4. **Update metadata:** call `zenodo_deposition_update` with the complete `metadata` object (`title`, `upload_type`, `description`, `creators`, `keywords`, etc.). Pass `formatLatex: true` whenever source text comes from LaTeX so Zenodo renders clean Unicode/HTML instead of raw ASCII macros.
5. **Publish (irreversible):** call `zenodo_deposition_publish` only after confirming the target (`production` vs `sandbox`), files, and metadata with the user. Publishing mints a permanent, immutable public DOI and locks uploaded files.

## Metadata-only cleanup across published records

Prefer `ops-zenodo` MCP tools over repo-local shell/PowerShell scripts so every published record in the account stays consistent:

1. **Audit all published depositions:** call `zenodo_audit_metadata` (read tier) to find any published record whose `title` or `description` still contains raw LaTeX, along with cleaned Unicode/HTML previews.
2. **Dry-run or apply updates:** call `zenodo_update_published_metadata` with the flagged `depositionIds` (`dryRun: true` to inspect diffs, then `dryRun: false` after user approval). It runs `edit -> PUT (sanitized) -> publish` with built-in 1,500 ms rate-limiting and without minting new DOIs.
3. For manual step-by-step metadata edits on a published record, use `zenodo_deposition_edit` -> `zenodo_deposition_update` -> `zenodo_deposition_publish` (or `zenodo_deposition_discard` to cancel).

## Rate limits and WAF 403 handling

- Requests are serialized with a minimum 1,500 ms inter-request delay and `User-Agent: tickit-ops-zenodo/1.0 (+https://github.com/mujakayadan/tickit)`.
- `429` (`Retry-After`) and `502`/`503`/`504` responses use bounded jittered exponential backoff.
- **WAF HTML `403` fast-fail:** if Zenodo's WAF returns an HTML `403` / `"unusual traffic"` challenge, `ops-zenodo` fails immediately with zero retries to avoid escalating the IP/WAF block. Do not retry via `curl`, `Invoke-WebRequest`, or ad-hoc Node scripts; instead:
  - trigger `.github/workflows/publish-zenodo.yml` in GitHub Actions (clean runner IP), or
  - upload manually in the Zenodo web UI, and
  - log any persistent suite/WAF blocker once with `control_report`.
