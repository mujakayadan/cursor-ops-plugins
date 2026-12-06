# 0005. Rename repository to `tickit` with integrated Copier templates and one-way GitOps

## Status

Proposed

## Context

`tickit` hosts both the 24-plugin canonical suite and the Copier project templates (`templates/python`, `templates/typescript`, `templates/java`) consumed by `ops-scaffold` (`FR-05`, `FR-06`). Because the repository and all templates currently hardcode `mujakayadan/cursor-ops-plugins`, keeping the old identifier creates confusion once Cursor is no longer the primary source format. Since the maintainer is the only downstream consumer of existing scaffolded templates, a clean rename and template update requires zero compatibility aliases.

## Decision

Rename the GitHub repository, npm package, Copier defaults, and generated project guidance cleanly to **`tickit`** (*Agen:tic tool:kit*, `mujakayadan/tickit`):

1. **Repository and package identity:** Rename package `"name": "tickit"` (`mujakayadan/tickit`), adopt `docs/assets/tickit-logo.svg` in documentation headers, and update user-agent / config references (`ops-research`, `copier.yml`).
2. **Copier & template references:** Update `DEFAULT_SOURCE` in `plugins/ops-scaffold/provider.ts`, `copier.yml`, `templates/_shared/agents-common.md.jinja`, `scaffold-template-authoring`, and generated `AGENTS.md` files to reference `mujakayadan/tickit` and canonical multi-harness terminology.
3. **Strict one-way GitOps & release flow:** Keep feature work on `<user>/<type>/<kebab-name>` -> `dev` (squash-merge) -> `main` (merge commit via promote PR) with `.github/workflows/release.yml` tagging `vX.Y.Z` directly on `main` as the Copier scaffold ref.

## Alternatives considered

| Option | Pros | Cons | Why not |
| --- | --- | --- | --- |
| Keep repository named `cursor-ops-plugins` | Zero link updates | Contradicts shift to canonical-by-default multi-harness toolkit | Misleads new sessions and contributors |
| Split templates out into a separate repository | Decouples template releases | Breaks single-PR atomic verification (`templates:test` + `ops-scaffold` sync) | Increases release coordination overhead for zero benefit |

## Consequences

- Easier: Clear brand identity (`tickit` + `litemcp` ecosystem), clean Copier defaults, and synchronized template CI checks (`T-010`, `T-012`).
- Harder: Any local checkouts and existing `.copier-answers.yml` `_src_path` entries require updating remote origin URLs to `mujakayadan/tickit` once the GitHub rename executes (`T-013`, `T-014`).
