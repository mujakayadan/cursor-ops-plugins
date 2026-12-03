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
| `hero_badge_cap` | `6` | Keep hero chips to 3 to 6 honest signals |
| `tone` | `friendly-natural` | Warm, natural, conversational, zero marketing fluff |
| `no_em_dashes` | `true` | Never use em-dashes or en-dashes in prose; use commas, colons, or short sentences |
| `card_grid` | `2-column` | HTML `<table>` with `width="50%" valign="top"` for 2 to 6 feature cards |
| `diagrams` | `mermaid` | `flowchart LR` / `TD` for pipelines; ASCII tree for directory layouts |

## Voice and style

- **Sound friendly and natural, not robotic or formal.** Write the way a helpful teammate explains things over coffee. Skip "seamlessly empowers", "next-generation", "cutting-edge", "robust and scalable", and "in today's ecosystem". Say plainly what the project does, why it's useful, and how to run it.
- **No em-dashes.** Never use `—` or `–` in sentences, taglines, or list items (not even for empty table cells; use `-` or `n/a` instead). Use commas, periods, colons, or parentheses so the writing feels relaxed and natural.
- **Keep sentences varied and human.** Mix short, clear sentences with helpful explanations. Use middle dots (`·`) in compact taglines if helpful.
- **Bold lead-ins for scannable bullets.** Write `- **Zero runtime deps.** Built on Node 24 built-ins only.` rather than flat unanchored bullets.
- **Light personality is welcome.** A touch of warmth or understated humor goes a long way, as long as everything stays clear and easy to follow.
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

Follow the hero with a `---` divider and a short, welcoming 2 to 3 sentence intro that explains the problem in plain terms and what the project does about it.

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

When replacing manual glue or bridging incompatible systems, put a compact comparison table near the top so a reader sees the difference in five seconds.

### 2. Two-column capability cards

For 2, 4, or 6 equal-weight modules or capabilities, use a clean 2-column HTML grid (renders cleanly on GitHub with predictable wrapping):

```html
<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Module or capability</h3>
      <p>Two short, friendly sentences explaining what it does and why you'd reach for it.</p>
      <p><code>src/module/</code></p>
    </td>
    <td width="50%" valign="top">
      <h3>Second capability</h3>
      <p>Concrete details with exact names and zero hand-waving.</p>
      <p><code>src/other/</code></p>
    </td>
  </tr>
</table>
```

### 3. Quick start

Put runnable commands early. Every command, flag, and script name must exist in the repo right now. Use neutral placeholders (`~/code/app`, `<owner>/<repo>`, `example.com`), and never include personal home directories or secrets.

### 4. Architecture and layout

- Use **Mermaid** (`flowchart LR` or `sequenceDiagram`) when inputs transform across layers or boundaries.
- Use a short annotated **tree block** only when directory structure helps contributors navigate.
- Use **`<details>`** blocks for exhaustive option/flag matrices or secondary examples so the main page stays crisp.
