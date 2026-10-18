# Smart Gantt Custom — editable source (v43)

A custom Obsidian Gantt timeline plugin for Markdown/Kanban tasks, featuring saved `.gantt` timeline documents, scope and grouping controls, draggable dates, Markdown labels, colored-tag styling, and experimental live Kanban/Relay interoperability.

**This repository contains the actual editable JavaScript and CSS behind the v43 plugin package**, not a minified bundle or a fake reconstruction of an unavailable TypeScript project. The runtime files at the root are the authoritative source. There is no TypeScript compiler or dependency installation required.

> **Origin / attribution:** This customization originated during experimentation with [nhannht/obsidian-smart-gantt](https://github.com/nhannht/obsidian-smart-gantt) (MIT-licensed). During development the plugin was reworked into a standalone, single-file JavaScript implementation rather than a continuation of upstream's TypeScript/React project. Consequently, do **not** try to apply this source tree as a patch to upstream or assume upstream's `src/` files correspond to this implementation.

## Repository files

| File | Purpose |
| --- | --- |
| `main.js` | **Canonical source**, unminified hand-readable plugin logic (~2,840 lines); also executable Obsidian entry point |
| `styles.css` | **Canonical source** for plugin appearance |
| `manifest.json` | Obsidian plugin manifest, including ID `smart-gantt` |
| `package.json` | Dependency-free validation/build commands |
| `scripts/check.mjs` | Syntax and manifest consistency validation |
| `scripts/build.mjs` | Copies the 3 plugin files into `dist/` |
| `AGENTS.md` | Critical editing instructions for AI coding assistants |
| `docs/ARCHITECTURE.md` | Features, file model, and important code entry points |
| `docs/TESTING.md` | Manual regression checklist, particularly Kanban/Relay and scroll position |
| `LICENSE`, `NOTICE.md` | Licensing and provenance notes |

## Install / test

1. Extract the repo and place `main.js`, `styles.css`, `manifest.json` in `<vault>/.obsidian/plugins/smart-gantt/`.
2. Enable/reload **Smart Gantt Custom** in Obsidian's Community plugins settings.
3. Use **New Smart Gantt timeline** to create/open a saved `.gantt` view.

**Important:** `smart-gantt` is also the upstream plugin ID. Do not enable the upstream and custom implementation simultaneously under the same plugin directory/ID. Back up existing plugin files before replacing them.

## Develop

Edit `main.js` and `styles.css` **directly**. The files are not generated build output.

```bash
npm run check   # validate source syntax/manifest; no npm install needed
npm run build   # also copies plugin files into dist/
```

`npm run build` does not bundle/transpile: the running plugin is already a single CommonJS module (`require('obsidian')`). Obsidian supplies the `obsidian` API at runtime, so `node main.js` is not a supported development test.

## Task syntax

```md
- [ ] **Write thesis section** #P1 @{2026-10-18}
- [ ] Revise draft #writing @{2026-10-18 to 2026-10-29}
```

The plugin also recognizes Tasks-style date emoji, Dataview fields, and some natural-language date expressions. It aims to preserve the existing Markdown notation and only rewrite the needed date token when dragging.

## Important status note

**v43 is the most recent provided plugin package**, including the v41 live Kanban hooks and v43 attempted render-generation/scroll-position fix. The earlier timeline **jump-to-start regression** after live Kanban updates was reported by the user; the v43 correction had not yet been explicitly verified by the user when this source repository was created. Treat that as a priority regression test, not as resolved.

See [AGENTS.md](AGENTS.md) before editing and [docs/TESTING.md](docs/TESTING.md) before publishing a new build.
