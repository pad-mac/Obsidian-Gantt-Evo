# Source architecture (v43)

This is a small, intentionally unbundled CommonJS plugin. `main.js` uses `require('obsidian')` and registers `SmartGanttCustomPlugin` with `module.exports` at the bottom.

## Core object model

- **Plugin:** `SmartGanttCustomPlugin` manages commands, settings, extension registration, plugin-level Kanban live-hook lifecycle, and `.gantt` tab behavior.
- **View:** `SmartGanttView extends TextFileView` handles a persistent `.gantt` document, sources Markdown tasks, builds the Gantt DOM, and commits drag changes.
- **Settings:** `SmartGanttSettingTab`, with a small set of global defaults and options.
- **Saved timeline:** `.gantt` contains JSON configuration, not copies of tasks; moving/renaming a timeline does not rewrite task notes.
- **Markdown source:** task lines remain in `.md` files with human-readable checkbox, tag, heading, and date syntax.

## Key data flow

`collectTasks()` chooses Markdown files by Current / Folder / All scope. For an open Kanban board it prefers the view's in-memory text over vault cached content. `parseTasksFromText()` walks Markdown lines, heading context, fenced sections, and checkbox lines. `render()` builds toolbar and task list, then `renderChart()` builds lanes/axis/task bars and restores viewport.

Dragging a bar invokes `commitTaskDates()` and `applyDateChange()`:

- **When board is open:** update Kanban TextFileView, ask it to save (Relay-compatible), immediately update the local Gantt model/render.
- **Otherwise:** write the Markdown via atomic vault processing when available and refresh from vault.

The date-picker side uses `scanKanbanLiveHooks()` to patch Kanban's in-memory `setState` and `setViewData` boundaries. It computes a lightweight date/check signature and passes relevant changed source text to `refreshFromLiveKanban()` without waiting for a file save. This is an internal-API compatibility bridge; changes to Kanban/Relay may require adjustment.

## Date and grouping model

- Kanban `@{date}` / `@{start to end}` is a primary supported representation; Tasks emoji and Dataview alternatives are recognized.
- `#P1`, `#P2`, `#P3` drive priority, including lane grouping.
- Alternative grouping: source note, heading level 2, heading level 3, priority, none.
- Heading-lane moves deliberately use conservative exact-line checks and only reposition an eligible line in the **same** Markdown file.
- Bar coloring supports Status, Priority Tag, and First Non-Priority Tag. Custom modes derive tag colors from actual rendered CSS.
- Checked tasks receive a checkmark badge on bars.

## Performance constraints

- The axis pre-generates only a bounded buffer and extends rightward in chunks on demand.
- Pointer dragging uses `requestAnimationFrame` rather than a full reparsing loop.
- Normal source modifications use a scoped/throttled refresh (fast isolated events; coalesced bursts).
- Live Kanban signals update only the changed file's parsed tasks.
- Resist implementing calendar indexing, fingerprint mapping, or automatic syncing until explicitly requested; Google Calendar remains **backlog only**.

## Source note on origin

A separate, **older** patch kit existed for upstream's TypeScript React tree. It is *not* the source of this custom single-file implementation and must not be mixed with it. The source in this repository is taken unchanged from the v43 installable ZIP.
