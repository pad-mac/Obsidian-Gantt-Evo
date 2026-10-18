# Regression checklist (manual Obsidian testing)

Static checks (`npm run check`) verify syntax and metadata only. They cannot simulate the Obsidian workspace, Kanban state manager, Relay, or DOM scroll behavior.

## Priority: viewport stability and live collaboration

- [ ] Open Kanban and Gantt alongside each other. Scroll Gantt far into a timeline. Drag a bar and resize both ends. **Viewport must not jump to start**.
- [ ] Repeatedly drag, including during local/remote Kanban state updates. Check for stale render callbacks, doubled renders, snap-back, and tooltip cleanup.
- [ ] With open Kanban, change a card's date picker: corresponding Gantt bar updates immediately *before* the disk save.
- [ ] With a second Relay collaborator, drag Gantt bar: remote Kanban card updates promptly; remote Gantt updates promptly **when the board is open**.
- [ ] Open Kanban and Gantt, change dates from remote collaborator: Gantt update is correct and stable.
- [ ] With board closed, Gantt date changes still write safely to the note; reopen Kanban and confirm correct text.
- [ ] Unload/reload plugin and reopen panes; no duplicate live-hook wrappers/listeners.

## Source integrity

- [ ] Single `@{YYYY-MM-DD}` round-trip through drag.
- [ ] Inclusive `@{YYYY-MM-DD to YYYY-MM-DD}` range resizes correctly.
- [ ] Bold/italic/links and non-date tags survive rewriting exactly.
- [ ] Do not duplicate/edit the wrong task when there are duplicate names or similar headings.
- [ ] Tasks-style emoji and Dataview-style dates still parse and retain style when modified.
- [ ] Drag task to a different H2/H3 lane in same file; verify conservative refusal for nested tasks/ambiguous headings.
- [ ] A line with indented children is not silently moved.
- [ ] Fenced Markdown code content does not become tasks/headings.

## UI, scope, performance

- [ ] `.gantt` creates, opens, renames, and retains per-view zoom, scope, collapsed lanes, colors, and display settings.
- [ ] Current-note view tracks switching among Markdown/Kanban notes.
- [ ] Folder and All files scopes include expected tasks; unrelated file changes do not cause unnecessary rerenders.
- [ ] Source-link and task locate respect open panes and existing notes; .gantt tabs are not overwritten.
- [ ] Zoom Day/Week/Month/Quarter; labels and tooltips stay aligned; date labels using tabular numerals render correctly.
- [ ] Scroll/drag on a large task set and across right-edge extensions remains smooth, without uncontrolled DOM growth.
- [ ] Theme + Colored Tags Wrangler styles are picked up in bar color modes.

## Known uncertainty at packaging time

**v43's viewport jump fix was proposed but not explicitly confirmed in live testing by the user.** Prior report was that after v41, any drag/change could jump to the beginning of the generated range; a v42 first fix did not resolve it. Test this first before other changes.
