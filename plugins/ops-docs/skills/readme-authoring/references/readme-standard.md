# README standard

Editable baseline for `readme-authoring`. Tune any setting or rule here to update how READMEs are written across projects, or override locally in `~/.ops/readme-standard.md`.

## Tunable profile

| Knob | Default | Notes |
| --- | --- | --- |
| `hero_align` | `center` | Centered `<h1>`, italic tagline, and badge strip |
| `badge_style` | `for-the-badge` | Shields.io `?style=for-the-badge` chips |
| `accent_color` | `FE428E` | Primary accent hex (brand/highlight chips) |
| `dark_color` | `1A1B27` | Slate badge color for secondary metadata |
| `neutral_color` | `181717` | Charcoal badge color (GitHub, runtime, CLI) |
| `highlight_color` | `30A2FF` | Cyan highlight for secondary callouts |
| `hero_badge_cap` | `6` | Keep hero chips to 3–6 honest signals |
| `tone` | `natural-engineer` | Direct, conversational, em-dashes (`—`), zero marketing fluff |
| `card_grid` | `2-column` | HTML `<table>` with `width="50%" valign="top"` for 2–6 feature cards |
| `diagrams` | `mermaid` | `flowchart LR` / `TD` for pipelines; ASCII tree for directory layouts |

## Voice and style

- **Talk like an engineer, not a press release.** Skip "seamlessly empowers", "next-generation", "cutting-edge", "robust and scalable", and "in today's ecosystem". Say what the thing does, why it exists, and what breaks without it.
- **Vary sentence rhythm.** Pair a short punchy sentence with a longer concrete one. Use em-dashes (`—`) for asides and middle dots (`·`) in compact taglines.
- **Bold lead-ins for scannable bullets.** Write `- **Zero runtime deps.** Built on Node 24 built-ins only.` rather than flat unanchored bullets.
- **Light personality is welcome when earned.** Dry, understated humor fits in small doses—never at the expense of clarity.
- **Current state only.** Describe how the code works right now. No history narration ("previously", "replaced", "no longer"), migration essays, or roadmap promises.

## Hero block template

```html
<h1 align="center">project-name</h1>

<p align="center">
  <em>One-line summary · Core capability · Runtime or constraint</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node-%3E%3D24-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node >= 24" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/License-MIT-FE428E?style=for-the-badge" alt="MIT License" />
</p>
```

Follow the hero with a `---` divider (or tight 2–3 sentence hook) that states the problem in one breath and what the project does in the next.

## Chips and badges

- **Standard technology colors**:
  - TypeScript: `3178C6` (`logo=typescript&logoColor=white`)
  - Python: `3776AB` (`logo=python&logoColor=white`)
  - Java: `ED8B00` (`logo=openjdk&logoColor=white`)
  - C++: `00599C` (`logo=cplusplus&logoColor=white`)
  - Node.js: `339933` (`logo=nodedotjs&logoColor=white`)
  - Docker: `2496ED` (`logo=docker&logoColor=white`)
  - GitHub Actions: `2088FF` (`logo=githubactions&logoColor=white`)
- **Only show badges backed by reality**: runtime/language, license, live GitHub workflow status (when a workflow exists), package registry (only if published), or key architectural constraints (`Runtime_Deps-0`). Never invent fake stats or unconfigured service badges.

## Structure patterns

### 1. Why / comparison table

When replacing manual glue or bridging incompatible systems, put a compact comparison table near the top so a reader sees the gap in five seconds.

### 2. Two-column capability cards

For 2, 4, or 6 equal-weight modules or capabilities, use a clean 2-column HTML grid (renders cleanly on GitHub with predictable wrapping):

```html
<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Module or capability</h3>
      <p>Two crisp sentences explaining what it owns and why it matters.</p>
      <p><code>src/module/</code></p>
    </td>
    <td width="50%" valign="top">
      <h3>Second capability</h3>
      <p>Concrete details—exact names, no hand-waving.</p>
      <p><code>src/other/</code></p>
    </td>
  </tr>
</table>
```

### 3. Quick start

Put runnable commands early. Every command, flag, and script name must exist in the repo right now. Use neutral placeholders (`~/code/app`, `<owner>/<repo>`, `example.com`)—never personal home directories or secrets.

### 4. Architecture and layout

- Use **Mermaid** (`flowchart LR` or `sequenceDiagram`) when inputs transform across layers or boundaries.
- Use a short annotated **tree block** only when directory structure helps contributors navigate.
- Use **`<details>`** blocks for exhaustive option/flag matrices or secondary examples so the main page stays crisp.
