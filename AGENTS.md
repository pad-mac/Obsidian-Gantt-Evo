# Agent instructions — Smart Gantt Custom

Start by reading `README.md`, `docs/ARCHITECTURE.md`, and `docs/TESTING.md`.

## Where to edit

- **Edit the root `main.js` and `styles.css` directly.** They are the complete, human-readable v43 sources and *also* the Obsidian runtime assets; there is no separate TypeScript source and no transpilation step.
- `manifest.json` must retain plugin ID `smart-gantt` unless the user explicitly requests a migration. If bumping versions, update both manifest and package.json.
- Preserve the plugin's own `.gantt` file persistence and per-view settings. Do not reintroduce workspace-dependent storage as the main store.
- Check syntax with `npm run check`. Build assets with `npm run build` (simple file copy).

## Non-negotiable behavior

1. Preserve Kanban-compatible `@{YYYY-MM-DD}` and `@{start to end}` parsing and **writeback**. Never introduce opaque IDs or additional metadata into user Markdown.
2. Do not lose inline formatting (`**bold**`, links, tags) while parsing/rendering task text.
3. Minimize mutation of Markdown. Prefer exact-line verification, atomic `vault.process` and safety checks for heading-lane moves. Test CRLF/LF and identical text lines.
4. For **open Kanban** views, Gantt date commits travel through `getViewData()` -> `setViewData(updated,false)` -> `requestSave()`; do not silently bypass this with `vault.modify` or `vault.process`, or Relay propagation can break. Without an open board, the atomic vault path remains.
5. Live Kanban hooks wrap Kanban `StateManager.setState` and view `setViewData`, use a date/check signature and microtask to update affected Gantts. Make sure wrappers are removed on plugin unload and do not recursively trigger full rerenders on every keystroke.
6. Preserve optimistic local Gantt date updates so drags do not visually snap back before Kanban's debounced save.
7. **Viewport preservation is fragile**: v41 introduced a jump-to-start regression. v43 attempted to guard against stale render callbacks; it still requires interactive confirmation. Do not rebuild chart or write `scrollLeft=0` unintentionally in an async callback.
8. Performance is central. Avoid new always-on vault indexing, unbounded date-axis DOM, polling loops, repeated full-vault rescans, or heavy work per pointermove; debounce unrelated edits and update only affected files when feasible.
9. Prefer existing Obsidian and theme CSS variables; sample CSS-rendered tag colors instead of hardcoded priority colors.
10. Keep `.gantt` views in tabs, source note opening above where possible, and dynamic Current-note scope behavior. Maintain compatibility with current file/folder/all views and grouping modes.

## Code waypoints (v43)

- Date parsing/writeback: `parseTaskDate`, `parseCheckboxLine`, `applyDateChange`.
- `.gantt` data model: `defaultTimelineConfig`, `sanitizeTimelineConfig`, `SmartGanttView.getViewData/setViewData`, `persistViewState`.
- Task sourcing and updates: `parseTasksFromText`, `collectTasks`, `refreshFromLiveKanban`, `refresh`, `render`.
- Timeline: `renderChart`, `attachDrag`, `commitTaskDates`.
- Task line move: `moveTaskToHeadingLane`.
- Live Kanban bridge: `buildKanbanDateSignature`, `acknowledgeKanbanLiveState`, `queueKanbanLiveSignal`, `scanKanbanLiveHooks`, `uninstallKanbanLiveHooks`.

## Before handing a build back

- Run `npm run check`; state if tests are limited to static checks.
- Test open and closed Kanban date edits, including Relay collaboration if available, without breaking performance.
- Check drag/resizing viewport scroll stability, unchanged cursor/scroll during rerenders, and saved `.gantt` reopens.
- Supply a ZIP containing only `main.js`, `styles.css`, `manifest.json` for installation *alongside* any source repository ZIP (keep those two intents separate).
