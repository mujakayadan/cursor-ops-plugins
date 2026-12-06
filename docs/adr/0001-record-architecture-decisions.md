# 0001. Record architecture decisions under `docs/adr/`

## Status

Accepted

## Context

`tickit` coordinates 24 security, provider, scaffolding, authoring, and review plugins across 7 distinct AI coding harnesses alongside integrated Copier project templates (`FR-01`–`FR-10`). Choices around manifest schema, privilege boundaries, HTTP vs. stdio MCP transport, and GitOps automation must stay traceable without narrating historical drift inside `README.md` or code comments.

## Decision

Record every significant architectural decision in numbered files under `docs/adr/NNNN-<decision>.md` following the current-state ADR format (`Status`, `Context`, `Decision`, `Alternatives considered`, `Consequences`). Rewrite an ADR cleanly when its decision changes and delete it if retired.

## Alternatives considered

| Option | Pros | Cons | Why not |
| --- | --- | --- | --- |
| Document rationale only in `README.md` or PR descriptions | Zero extra files | Rationale is buried in git history and crowded out of `README.md` | Hard for contributors to audit current constraints |
| Single monolithic decisions section in `ARCHITECTURE.md` | One file to open | Alternatives and consequences clutter container and security views | Harder to link individual decisions directly from `TODO.md` tasks |

## Consequences

- Easier: Every `TODO.md` task traces both functional/non-functional requirements and explicit architectural ADRs.
- Harder: Changing a structural decision requires updating both the relevant ADR and `ARCHITECTURE.md` in the same PR.
