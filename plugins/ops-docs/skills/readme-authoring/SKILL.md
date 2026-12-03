---
name: readme-authoring
description: Create, redesign, or polish repository README.md files with structured hero sections, shields.io chips, feature cards, tables, diagrams, and natural, friendly engineering prose. Use when the user asks to write, spruce up, or standardize a README, or to tune the README style standard.
---

# README authoring

Write READMEs that sound like a friendly, experienced engineer walking a teammate through a tool: welcoming, easy to scan, grounded in the actual codebase, and visually clean without reading like a marketing page.

## 1. Load the standard

Read [the README standard](references/readme-standard.md) before drafting. If `~/.ops/readme-standard.md` exists on the machine, apply its overrides on top of the baseline standard.

## 2. Inspect the repo before writing

Never invent flags, scripts, exports, or badges. Read the source of truth first:

1. **Package / build manifest** (`package.json`, `pyproject.toml`, `Cargo.toml`, `pom.xml`): exact package name, license, runtime floor (`engines`, `requires-python`), package manager, and runnable scripts.
2. **Entrypoints and CLI**: public exports (`src/index.ts`, `__init__.py`) and CLI help/flags (`src/cli.ts`).
3. **Repository layout**: top-level files, `LICENSE`, `.github/workflows/` (real CI check names), and tests.
4. **Existing docs**: current `README.md` and `AGENTS.md` (if present), to preserve any project-specific constraints.

## 3. Match layout to project size

- **Library or CLI**: Centered hero (title, tagline, 3 to 6 `for-the-badge` chips, 2 to 3 sentence hook) -> Why / What it solves -> Quick start -> Architecture or 2-column capability cards -> CLI / API reference tables -> Development.
- **Multi-package or plugin suite**: Hero -> Overview table -> Get started -> Architecture (Mermaid diagram + layers) -> Repository layout tree -> Major subsystems -> Contributing / CI.

Omit sections that don't earn their space. A small CLI does not need a six-table enterprise manual.

## 4. Apply voice, visual craft, and accuracy

Follow every rule in [the README standard](references/readme-standard.md):

- **Voice**: natural, warm, friendly, and direct, with zero em-dashes, zero corporate hype, and bold lead-ins on list items (`- **Zero runtime deps.** ...`).
- **Visuals**: shields.io `for-the-badge` chips using the standard palette, aligned Markdown tables, optional 2-column HTML `<table>` cards for parallel capabilities, Mermaid diagrams for flows, and `<details>` blocks for long reference matrices.
- **Accuracy (`docs-current`)**: present tense only (no "previously", "migrated from", or changelogs), verified relative links, exact script/flag names, and zero personal paths or secrets.

## 5. Verify before finishing

1. Check every relative link (`[label](path)`) resolves to an existing file in the repo.
2. Check every command, flag, and identifier against the code you read.
3. Confirm there are no em-dashes, no user-home paths (`C:\Users\<name>`, `/home/<name>`), and no emails or tokens in examples.

## 6. Tune the standard when asked

When the user asks to adjust the README style (colors, badge style, tone, section defaults, or layout rules):

- Update [the README standard](references/readme-standard.md) for suite-wide changes (and deliver through GitOps PR to `dev`), or `~/.ops/readme-standard.md` for machine-local tweaks.
- Keep this `SKILL.md` aligned if any workflow step changes.
