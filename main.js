'use strict';

const {
  Plugin,
  TextFileView,
  PluginSettingTab,
  Setting,
  MarkdownRenderer,
  MarkdownView,
  Component,
  Notice,
  setIcon,
  AbstractInputSuggest,
  WorkspaceLeaf,
  TFolder,
  TFile,
} = require('obsidian');

const VIEW_TYPE = 'smart-gantt';
const GANTT_EXTENSION = 'gantt';
const CONFIG_VERSION = 1;
const DAY_MS = 86400000;
const LABEL_WIDTH = 238;
const ROW_HEIGHT = 38;
const AXIS_HEIGHT = 52;
const LANE_HEIGHT = 26;
const CONTROL_GUTTER = 34;

const DEFAULT_SETTINGS = {
  scope: 'current',
  folderPath: '',
  showOpen: true,
  showDone: true,
  showNames: false,
  showTaskList: false,
  shortBarLabelWidth: 220,
  zoom: 'day',
  groupBy: 'source',
  barColorMode: 'status',
};

function pad2(n) { return String(n).padStart(2, '0'); }
function isoDate(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function atStartOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function addDays(d, days) { const n = new Date(d); n.setDate(n.getDate() + days); return n; }
function dayNumber(d) { return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS; }
function daysBetween(a, b) { return Math.round(dayNumber(b) - dayNumber(a)); }
function sameDay(a, b) { return isoDate(a) === isoDate(b); }
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function normalizeFolderPath(path) { return String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim(); }

function parseIso(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d;
}

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function parseNaturalFallback(text, now = new Date()) {
  let m = /\b(\d{4}-\d{2}-\d{2})\s+(?:to|through|until|[-–—])\s+(\d{4}-\d{2}-\d{2})\b/i.exec(text);
  if (m) {
    const a = parseIso(m[1]); const b = parseIso(m[2]);
    if (a && b) return { start: a, end: b, raw: m[0] };
  }

  m = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text);
  if (m) {
    const d = parseIso(m[1]);
    if (d) return { start: d, end: d, raw: m[0] };
  }

  m = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,)?\s+(\d{4})\b/i.exec(text);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const d = new Date(Number(m[3]), month, Number(m[2]));
    return { start: d, end: d, raw: m[0] };
  }

  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/i.exec(text);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    const d = new Date(Number(m[3]), month, Number(m[1]));
    return { start: d, end: d, raw: m[0] };
  }

  m = /\b(today|tomorrow|yesterday)\b/i.exec(text);
  if (m) {
    const base = atStartOfDay(now);
    const offset = m[1].toLowerCase() === 'tomorrow' ? 1 : m[1].toLowerCase() === 'yesterday' ? -1 : 0;
    const d = addDays(base, offset);
    return { start: d, end: d, raw: m[0] };
  }

  m = /\bnext\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(text);
  if (m) {
    const target = WEEKDAYS[m[1].toLowerCase()];
    const base = atStartOfDay(now);
    let delta = (target - base.getDay() + 7) % 7;
    if (delta === 0) delta = 7;
    const d = addDays(base, delta);
    return { start: d, end: d, raw: m[0] };
  }
  return null;
}

function normalizeSpan(start, end) {
  if (!start && !end) return null;
  let a = start || end;
  let b = end || start;
  if (dayNumber(b) < dayNumber(a)) [a, b] = [b, a];
  return { start: atStartOfDay(a), end: atStartOfDay(b) };
}

function parseTaskDate(content) {
  let m = /@\{\s*(\d{4}-\d{2}-\d{2})(?:\s+to\s+(\d{4}-\d{2}-\d{2}))?\s*}/i.exec(content);
  if (m) {
    const span = normalizeSpan(parseIso(m[1]), parseIso(m[2] || m[1]));
    if (span) return { ...span, source: 'kanban', raw: m[0] };
  }

  const tasksStart = /🛫\s*(\d{4}-\d{2}-\d{2})(?:\s+\d{1,2}:\d{2})?/.exec(content);
  const tasksDue = /📅\s*(\d{4}-\d{2}-\d{2})(?:\s+\d{1,2}:\d{2})?/.exec(content);
  if (tasksStart || tasksDue) {
    const span = normalizeSpan(parseIso(tasksStart?.[1]), parseIso(tasksDue?.[1]));
    if (span) return { ...span, source: 'tasks', raw: null };
  }

  const dvStart = /\[start::\s*([^\]]+?)\s*]/i.exec(content);
  const dvDue = /\[due::\s*([^\]]+?)\s*]/i.exec(content);
  if (dvStart || dvDue) {
    const getIso = (match) => match && /\d{4}-\d{2}-\d{2}/.exec(match[1])?.[0];
    const span = normalizeSpan(parseIso(getIso(dvStart)), parseIso(getIso(dvDue)));
    if (span) return { ...span, source: 'dataview', raw: null };
  }

  const natural = parseNaturalFallback(content);
  if (natural) return { ...natural, source: 'natural' };
  return null;
}

function stripDisplayDateTokens(text) {
  return String(text)
    .replace(/@\{\s*\d{4}-\d{2}-\d{2}(?:\s+to\s+\d{4}-\d{2}-\d{2})?\s*}/gi, '')
    .replace(/🛫\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/📅\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/⏳\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/➕\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/✅\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/❌\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/\[(?:start|due|scheduled|created|completion|cancelled)::[^\]]*]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function flattenHeadings(text) {
  return String(text).replace(/^\s{0,3}#{1,6}\s+/gm, '');
}

function parseAtxHeading(line) {
  const m = /^\s{0,3}(#{1,6})[\t ]+(.+?)\s*$/.exec(String(line || ''));
  if (!m) return null;
  let text = m[2].replace(/[\t ]+#+[\t ]*$/, '').trim();
  return { level: m[1].length, text };
}

function headingLaneLabel(value, level) {
  const text = String(value || '').trim();
  return text || `No Lv ${level} Heading`;
}

function scanMarkdownHeadings(lines) {
  const headings = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i] || '');
    const fenceMatch = /^\s{0,3}(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = parseAtxHeading(line);
    if (heading) headings.push({ index: i, level: heading.level, text: heading.text });
  }
  return headings;
}

function findSafeTaskLineIndex(lines, task) {
  const expected = Number(task?.lineNo);
  const original = String(task?.originalLine || '');
  if (Number.isInteger(expected) && expected >= 0 && expected < lines.length && lines[expected] === original) return expected;
  const matches = [];
  for (let i = 0; i < lines.length; i++) if (lines[i] === original) matches.push(i);
  return matches.length === 1 ? matches[0] : -1;
}

function leadingIndentWidth(line) {
  const m = /^(\s*)/.exec(String(line || ''));
  if (!m) return 0;
  let width = 0;
  for (const ch of m[1]) width += ch === '\t' ? 4 : 1;
  return width;
}

function hasImmediateIndentedChild(lines, index) {
  if (index < 0 || index + 1 >= lines.length) return false;
  const next = String(lines[index + 1] || '');
  if (!next.trim()) return false;
  return leadingIndentWidth(next) > leadingIndentWidth(lines[index]);
}

function taskPriority(content) {
  // Priority is intentionally derived only from the user's canonical tags.
  // If malformed content contains more than one, the highest priority wins.
  let best = null;
  const re = /#P([123])\b/gi;
  let match;
  while ((match = re.exec(String(content || '')))) {
    const value = Number(match[1]);
    if (best == null || value < best) best = value;
  }
  return best;
}

function priorityLaneInfo(priority) {
  if (priority === 1) return { key: 'priority:1', label: 'Priority 1', path: 'Priority 1', order: 1 };
  if (priority === 2) return { key: 'priority:2', label: 'Priority 2', path: 'Priority 2', order: 2 };
  if (priority === 3) return { key: 'priority:3', label: 'Priority 3', path: 'Priority 3', order: 3 };
  return { key: 'priority:none', label: 'No Priority', path: 'No Priority', order: 4 };
}

function parseCheckboxLine(line, lineNo, file, headingContext = null) {
  const m = /^(\s*)([-*+])\s+\[([^\]])\]\s*(.*)$/.exec(line);
  if (!m) return null;
  const mark = m[3];
  const content = m[4];
  const date = parseTaskDate(content);
  return {
    id: `${file.path}:${lineNo}`,
    file,
    lineNo,
    originalLine: line,
    prefix: `${m[1]}${m[2]} [${mark}] `,
    checked: mark !== ' ',
    content,
    display: stripDisplayDateTokens(content),
    heading2: headingContext?.heading2 || '',
    heading3: headingContext?.heading3 || '',
    priority: taskPriority(content),
    ...(date || {}),
  };
}

function applyDateChange(line, task, start, end) {
  const a = isoDate(start), b = isoDate(end);
  if (task.source === 'kanban') {
    const replacement = sameDay(start, end) ? `@{${a}}` : `@{${a} to ${b}}`;
    return line.replace(/@\{\s*\d{4}-\d{2}-\d{2}(?:\s+to\s+\d{4}-\d{2}-\d{2})?\s*}/i, replacement);
  }
  if (task.source === 'tasks') {
    let next = line
      .replace(/🛫\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
      .replace(/📅\s*\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2})?/g, '')
      .replace(/\s{2,}/g, ' ').trimEnd();
    return sameDay(start, end) ? `${next} 📅 ${b}` : `${next} 🛫 ${a} 📅 ${b}`;
  }
  if (task.source === 'dataview') {
    let next = line
      .replace(/\[(?:start|due)::[^\]]*]/gi, '')
      .replace(/\s{2,}/g, ' ').trimEnd();
    return sameDay(start, end) ? `${next} [due:: ${b}]` : `${next} [start:: ${a}] [due:: ${b}]`;
  }
  if (task.source === 'natural' && task.raw) {
    const replacement = sameDay(start, end) ? a : `${a} to ${b}`;
    const idx = line.indexOf(task.raw);
    if (idx !== -1) return line.slice(0, idx) + replacement + line.slice(idx + task.raw.length);
  }
  return line;
}

function zoomSpec(zoom) {
  switch (zoom) {
    case 'week': return { pxPerDay: 12, pad: 21, tick: 7 };
    case 'month': return { pxPerDay: 5, pad: 45, tick: 7 };
    case 'quarter': return { pxPerDay: 2.1, pad: 100, tick: 30 };
    default: return { pxPerDay: 28, pad: 10, tick: 1 };
  }
}

function button(label, title, onClick, active = false) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `sgc-button${active ? ' is-active' : ''}`;
  el.textContent = label;
  el.title = title || label;
  el.addEventListener('click', onClick);
  return el;
}

class FolderPathSuggest extends AbstractInputSuggest {
  constructor(app, inputEl) {
    super(app, inputEl);
    this.inputEl = inputEl;
    this.limit = 50;
    // Cache paths for this input so suggestions stay cheap while typing, even
    // in larger vaults. A fresh suggester is created on each view render.
    this.folderPaths = app.vault.getAllLoadedFiles()
      .filter(file => file instanceof TFolder)
      .map(folder => normalizeFolderPath(folder.path))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }

  getSuggestions(query) {
    const q = normalizeFolderPath(query).toLowerCase();
    if (!q) return this.folderPaths.slice(0, this.limit);
    const starts = [];
    const contains = [];
    for (const path of this.folderPaths) {
      const lower = path.toLowerCase();
      if (lower.startsWith(q)) starts.push(path);
      else if (lower.includes(q)) contains.push(path);
    }
    return starts.concat(contains).slice(0, this.limit);
  }

  renderSuggestion(path, el) {
    el.setText(path);
  }

  selectSuggestion(path) {
    this.setValue(path);
    this.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    this.inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    this.close();
  }
}

function defaultTimelineConfig(plugin, currentFilePath = '') {
  return {
    version: CONFIG_VERSION,
    scope: plugin.settings.scope || 'current',
    folderPath: normalizeFolderPath(plugin.settings.folderPath || ''),
    currentFilePath: currentFilePath || '',
    zoom: plugin.settings.zoom || 'day',
    groupBy: plugin.settings.groupBy || 'source',
    barColorMode: plugin.settings.barColorMode || 'status',
    showNames: !!plugin.settings.showNames,
    showDone: !!plugin.settings.showDone,
    toolbarVisible: true,
    collapsedLanes: [],
  };
}

function sanitizeTimelineConfig(value, fallback) {
  const src = value && typeof value === 'object' ? value : {};
  const out = Object.assign({}, fallback);
  out.version = CONFIG_VERSION;
  if (['current', 'folder', 'all'].includes(src.scope)) out.scope = src.scope;
  if (typeof src.folderPath === 'string') out.folderPath = normalizeFolderPath(src.folderPath);
  if (typeof src.currentFilePath === 'string') out.currentFilePath = src.currentFilePath;
  if (['day', 'week', 'month', 'quarter'].includes(src.zoom)) out.zoom = src.zoom;
  if (['none', 'source', 'heading2', 'heading3', 'priority'].includes(src.groupBy)) out.groupBy = src.groupBy;
  if (['status', 'priority', 'nonpriority'].includes(src.barColorMode)) out.barColorMode = src.barColorMode;
  if (typeof src.showNames === 'boolean') out.showNames = src.showNames;
  if (typeof src.showDone === 'boolean') out.showDone = src.showDone;
  if (typeof src.toolbarVisible === 'boolean') out.toolbarVisible = src.toolbarVisible;
  if (Array.isArray(src.collapsedLanes)) out.collapsedLanes = src.collapsedLanes.filter(v => typeof v === 'string');
  return out;
}

function serializeTimelineConfig(config) {
  return JSON.stringify(config, null, 2) + '\n';
}

class SmartGanttView extends TextFileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.refreshTimer = null;
    this.refreshTimerDueAt = 0;
    this.lastFastSourceRefreshAt = 0;
    this.renderComponent = new Component();
    this.allowNoFile = true;
    this.currentFilePath = plugin.getCurrentMarkdownPath();
    this.viewScope = plugin.settings.scope || 'current';
    this.viewFolderPath = plugin.settings.folderPath || '';
    this.viewZoom = plugin.settings.zoom || 'day';
    this.groupBy = plugin.settings.groupBy || 'source';
    this.barColorMode = plugin.settings.barColorMode || 'status';
    this.tagColorCache = new Map();
    this.showNames = !!plugin.settings.showNames;
    this.showDone = !!plugin.settings.showDone;
    this.toolbarVisible = true;
    this.configLoadError = null;
    this.collapsedLanes = new Set();
    this.scrollState = { left: 0, top: 0, anchorDay: null, initialized: false };
    this.isOpened = false;
    this.leafContentHost = null;
    this.activeTooltip = null;
    this.activePicker = null;
    this.inputSuggests = [];
    this.headingLaneDragTask = null;
    this.liveKanbanRefreshQueued = false;
    // Monotonic render generation. A fast Kanban/Relay signal can arrive while
    // another render's requestAnimationFrame is still pending; stale callbacks
    // must never write their detached scroll position back into the live view.
    this.renderEpoch = 0;
  }

  getViewType() { return VIEW_TYPE; }

  getDisplayText() {
    if (this.viewScope === 'folder') {
      const folder = normalizeFolderPath(this.viewFolderPath);
      const label = folder ? folder.split('/').filter(Boolean).pop() : 'Folder';
      return `Gantt — ${label}`;
    }
    if (this.viewScope === 'all') return 'Gantt — All files';
    return 'Gantt — Current note';
  }

  updateTabTitle() {
    // Obsidian asks the view for getDisplayText() when its leaf header updates.
    // updateHeader() is available on current desktop builds; keep a harmless
    // layout-change fallback for older builds.
    try {
      if (this.leaf && typeof this.leaf.updateHeader === 'function') this.leaf.updateHeader();
      else this.app.workspace.trigger('layout-change');
    } catch (_) {}
  }

  getIcon() { return 'calendar-range'; }

  adoptCurrentMarkdown(path) {
    if (this.viewScope !== 'current' || !path || path === this.currentFilePath) return;
    this.currentFilePath = path;
    // Keep the calendar viewport where the user left it; only the task source changes.
    void this.persistViewState();
    this.scheduleRefresh();
  }

  findPaneAboveLeaf() {
    const sourceEl = this.containerEl;
    if (!sourceEl || typeof sourceEl.getBoundingClientRect !== 'function') return null;
    const sourceRect = sourceEl.getBoundingClientRect();
    if (!sourceRect.width || !sourceRect.height) return null;
    const sourceRoot = this.leaf?.getRoot?.();
    const sourceCx = (sourceRect.left + sourceRect.right) / 2;
    let best = null;
    let bestScore = Infinity;

    try {
      this.app.workspace.iterateRootLeaves(leaf => {
        if (!leaf || leaf === this.leaf) return;
        if (sourceRoot && leaf.getRoot?.() !== sourceRoot) return;
        const el = leaf.view?.containerEl;
        if (!el || typeof el.getBoundingClientRect !== 'function') return;
        const rect = el.getBoundingClientRect();
        // Hidden tabs have no useful geometry; only the visible leaf represents its pane.
        if (rect.width < 40 || rect.height < 40) return;
        const overlap = Math.min(sourceRect.right, rect.right) - Math.max(sourceRect.left, rect.left);
        const needed = Math.min(sourceRect.width, rect.width) * 0.35;
        if (overlap < needed) return;
        const sourceCy = (sourceRect.top + sourceRect.bottom) / 2;
        const cy = (rect.top + rect.bottom) / 2;
        if (cy >= sourceCy - 24) return;
        const gap = Math.max(0, sourceRect.top - rect.bottom);
        const cx = (rect.left + rect.right) / 2;
        const score = gap * 8 + Math.abs(cx - sourceCx);
        if (score < bestScore) { bestScore = score; best = leaf; }
      });
    } catch (_) {}
    return best;
  }

  prepareContentPane() {
    const workspace = this.app.workspace;
    const anchor = this.findPaneAboveLeaf() || this.leaf;
    // Activating the existing pane is only a routing step. Do not let that
    // temporary activation redefine a Current-note Gantt before the target opens.
    this.plugin.suppressCurrentTracking = true;
    try {
      if (anchor) workspace.setActiveLeaf(anchor, { focus: false });
      return workspace.getLeaf('tab');
    } finally {
      this.plugin.suppressCurrentTracking = false;
    }
  }

  async openInternalLinkAbove(target, sourcePath) {
    const workspace = this.app.workspace;
    const anchor = this.findPaneAboveLeaf() || this.leaf;
    this.plugin.suppressCurrentTracking = true;
    try {
      if (anchor) workspace.setActiveLeaf(anchor, { focus: false });
    } finally {
      this.plugin.suppressCurrentTracking = false;
    }
    // 'tab' guarantees a new tab in the pane we just made the preferred location.
    await workspace.openLinkText(target, sourcePath, 'tab');
  }

  getTimelineConfig() {
    return {
      version: CONFIG_VERSION,
      scope: this.viewScope,
      folderPath: normalizeFolderPath(this.viewFolderPath),
      currentFilePath: this.currentFilePath || '',
      zoom: this.viewZoom,
      groupBy: this.groupBy,
      barColorMode: this.barColorMode,
      showNames: this.showNames,
      showDone: this.showDone,
      toolbarVisible: this.toolbarVisible,
      collapsedLanes: Array.from(this.collapsedLanes),
    };
  }

  applyTimelineConfig(config) {
    this.viewScope = config.scope;
    this.viewFolderPath = config.folderPath;
    this.currentFilePath = config.currentFilePath || '';
    this.viewZoom = config.zoom;
    this.groupBy = config.groupBy;
    this.barColorMode = config.barColorMode || 'status';
    this.showNames = config.showNames;
    this.showDone = config.showDone;
    this.toolbarVisible = config.toolbarVisible;
    this.collapsedLanes = new Set(config.collapsedLanes || []);
    this.updateTabTitle();
  }

  getViewData() {
    const data = serializeTimelineConfig(this.getTimelineConfig());
    this.data = data;
    return data;
  }

  setViewData(data, clear) {
    if (clear) this.clear();
    this.data = typeof data === 'string' ? data : '';
    const fallback = defaultTimelineConfig(this.plugin, this.plugin.getCurrentMarkdownPath());
    try {
      const parsed = this.data.trim() ? JSON.parse(this.data) : {};
      const config = sanitizeTimelineConfig(parsed, fallback);
      if (config.scope === 'current') {
        config.currentFilePath = this.plugin.getCurrentMarkdownPath() || config.currentFilePath;
      }
      this.applyTimelineConfig(config);
      this.configLoadError = null;
    } catch (error) {
      this.applyTimelineConfig(fallback);
      this.configLoadError = error;
    }
    if (this.isOpened) void this.refresh();
  }

  clear() {
    this.hideActiveTooltip();
    this.closeInputSuggests();
    if (this.contentEl) this.contentEl.empty();
  }

  async persistViewState() {
    // Timeline options live in the .gantt file, not in transient workspace
    // layout state. TextFileView debounces writes and also saves on close.
    this.data = serializeTimelineConfig(this.getTimelineConfig());
    try { this.requestSave(); } catch (_) {}
  }

  closeInputSuggests() {
    for (const suggest of this.inputSuggests || []) {
      try { suggest.close(); } catch (_) {}
    }
    this.inputSuggests = [];
  }

  async onOpen() {
    try { await super.onOpen(); } catch (_) {}
    this.isOpened = true;
    this.contentEl.addClass('smart-gantt-custom-root');
    this.leafContentHost = this.containerEl?.closest?.('.workspace-leaf-content') || null;
    if (this.leafContentHost) this.leafContentHost.classList.add('sgc-hide-view-header');
    this.renderComponent.load();
    this.updateTabTitle();
    // Kanban keeps an in-memory board state before TextFileView/requestSave has
    // flushed it to the vault. Listen to that live state through the plugin-level
    // bridge so date-picker changes can reach the Gantt immediately rather than
    // waiting for a later Vault.modify event.
    this.plugin.scanKanbanLiveHooks();
    this.registerEvent(this.app.workspace.on('layout-change', () => this.plugin.scanKanbanLiveHooks()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.plugin.scanKanbanLiveHooks()));
    this.registerEvent(this.app.vault.on('modify', file => {
      if (this.file && file && file.path === this.file.path) return;
      // Source-file changes are the latency-sensitive path (including Relay
      // updates arriving through an open Kanban). Refresh those quickly, but
      // only when the file can actually contribute tasks to this Gantt. A
      // small throttle keeps continuous typing from turning into continuous
      // full timeline renders.
      this.scheduleSourceRefresh(file);
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      if (file && file.path === this.currentFilePath) this.currentFilePath = '';
      this.scheduleRefresh();
    }));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      let changed = false;
      if (oldPath === this.currentFilePath) {
        this.currentFilePath = file.path;
        changed = true;
      }
      const oldFolder = normalizeFolderPath(oldPath);
      if (this.viewFolderPath && (this.viewFolderPath === oldFolder || this.viewFolderPath.startsWith(`${oldFolder}/`))) {
        const suffix = this.viewFolderPath.slice(oldFolder.length);
        this.viewFolderPath = normalizeFolderPath(`${file.path}${suffix}`);
        changed = true;
      }
      if (changed) void this.persistViewState();
      this.scheduleRefresh();
    }));
    await this.refresh();
  }

  async onClose() {
    this.isOpened = false;
    this.headingLaneDragTask = null;
    this.hideActiveTooltip();
    this.closeActivePicker();
    this.closeInputSuggests();
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.refreshTimerDueAt = 0;
    if (this.leafContentHost) this.leafContentHost.classList.remove('sgc-hide-view-header');
    this.leafContentHost = null;
    this.renderComponent.unload();
    try { await super.onClose(); } catch (_) {}
  }

  fileAffectsCurrentView(file) {
    if (!(file instanceof TFile) || file.extension !== 'md') return false;
    if (this.viewScope === 'current') return !!this.currentFilePath && file.path === this.currentFilePath;
    if (this.viewScope === 'folder') {
      const folder = normalizeFolderPath(this.viewFolderPath);
      return !!folder && file.path.startsWith(`${folder}/`);
    }
    return this.viewScope === 'all';
  }

  scheduleSourceRefresh(file) {
    if (!this.fileAffectsCurrentView(file)) return;

    // An isolated source change (for example a Relay date update) should be
    // visible almost immediately. During a burst of edits, however, cap full
    // Gantt rerenders to roughly 2.5/sec so typing/collaboration cannot create
    // a new performance hot path.
    const now = Date.now();
    const minGap = 400;
    const sinceFast = now - this.lastFastSourceRefreshAt;
    const delay = sinceFast >= minGap ? 60 : Math.max(60, minGap - sinceFast);
    this.scheduleRefresh(delay, true);
  }

  scheduleRefresh(delay = 350, fastSource = false) {
    const dueAt = Date.now() + delay;

    // Never let a later event postpone an already-earlier refresh. This gives
    // single Relay/Kanban changes low latency while naturally coalescing bursts.
    if (this.refreshTimer && this.refreshTimerDueAt && this.refreshTimerDueAt <= dueAt) return;
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);

    this.refreshTimerDueAt = dueAt;
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      this.refreshTimerDueAt = 0;
      if (fastSource) this.lastFastSourceRefreshAt = Date.now();
      void this.refresh();
    }, Math.max(0, delay));
  }

  parseTasksFromText(file, text) {
    const all = [];
    const lines = String(text || '').split(/\r?\n/);
    let heading2 = '';
    let heading3 = '';
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fenceMatch = /^\s{0,3}(```+|~~~+)/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!fence) fence = marker;
        else if (fence === marker) fence = null;
        continue;
      }
      if (fence) continue;

      const heading = parseAtxHeading(line);
      if (heading) {
        if (heading.level === 1) {
          heading2 = '';
          heading3 = '';
        } else if (heading.level === 2) {
          heading2 = heading.text;
          heading3 = '';
        } else if (heading.level === 3) {
          heading3 = heading.text;
        }
        continue;
      }

      const task = parseCheckboxLine(line, i, file, { heading2, heading3 });
      if (task) all.push(task);
    }
    return all;
  }

  async collectTasks() {
    let files = this.app.vault.getMarkdownFiles();
    if (this.viewScope === 'current') {
      const source = this.currentFilePath ? this.app.vault.getAbstractFileByPath(this.currentFilePath) : null;
      files = source instanceof TFile && source.extension === 'md' ? [source] : [];
    } else if (this.viewScope === 'folder') {
      const folder = normalizeFolderPath(this.viewFolderPath);
      files = folder ? files.filter(file => file.path.startsWith(`${folder}/`)) : [];
    }
    const all = [];
    for (const file of files) {
      let text;
      // If a Kanban board is open, its TextFileView is newer than the vault
      // during a debounced save. Prefer that live representation. This is cheap
      // (only open boards are considered) and removes the save-latency gap.
      const liveLeaf = this.findOpenKanbanLeaf(file);
      try {
        if (liveLeaf?.view && typeof liveLeaf.view.getViewData === 'function') {
          text = String(liveLeaf.view.getViewData() ?? '');
        } else {
          text = await this.app.vault.cachedRead(file);
        }
      } catch (_) {
        try { text = await this.app.vault.cachedRead(file); } catch (_) { continue; }
      }
      all.push(...this.parseTasksFromText(file, text));
    }
    return all;
  }

  async refreshFromLiveKanban(file, text) {
    if (!this.fileAffectsCurrentView(file)) return;
    if (!Array.isArray(this.allTasks)) {
      await this.refresh();
      return;
    }

    const replacement = this.parseTasksFromText(file, text);
    const current = this.allTasks;
    const first = current.findIndex(task => task.file?.path === file.path);
    const kept = current.filter(task => task.file?.path !== file.path);

    // Preserve the source-file ordering used by normal collectTasks() so lane
    // order does not jump just because a live Kanban signal arrived.
    if (first < 0) {
      this.allTasks = kept.concat(replacement);
    } else {
      const beforeCount = current.slice(0, first).filter(task => task.file?.path !== file.path).length;
      this.allTasks = kept.slice(0, beforeCount).concat(replacement, kept.slice(beforeCount));
    }

    this.tasks = this.allTasks.filter(t => t.start && t.end)
      .filter(t => (t.checked ? this.showDone : this.plugin.settings.showOpen));
    await this.render();
  }

  async refresh() {
    // Re-sample rendered tag colors on every refresh. Priority mode only has
    // three possible tags, so this is effectively free and it lets theme, CSS
    // snippet, or Colored Tags Wrangler changes take effect on the next refresh.
    this.tagColorCache.clear();
    const all = await this.collectTasks();
    this.allTasks = all;
    const dated = all.filter(t => t.start && t.end)
      .filter(t => (t.checked ? this.showDone : this.plugin.settings.showOpen));
    this.tasks = dated;
    await this.render();
  }

  async render() {
    const renderEpoch = ++this.renderEpoch;
    this.hideActiveTooltip();
    this.closeActivePicker();
    this.closeInputSuggests();
    this.headingLaneDragTask = null;
    const root = this.contentEl;
    root.empty();
    root.addClass('smart-gantt-custom-root');

    if (this.configLoadError) {
      const warning = root.createDiv({ cls: 'sgc-config-warning' });
      warning.setText('This .gantt file contains invalid JSON. The timeline is using default settings until the file is corrected or a setting is changed.');
    }

    if (this.toolbarVisible) {
      const toolbar = root.createDiv({ cls: 'sgc-toolbar' });
      const zooms = [['D', 'day'], ['W', 'week'], ['M', 'month'], ['Q', 'quarter']];
      for (const [label, value] of zooms) {
        toolbar.appendChild(button(label, `${value[0].toUpperCase()}${value.slice(1)} zoom`, async () => {
          this.viewZoom = value;
          await this.persistViewState();
          await this.render();
        }, this.viewZoom === value));
      }
      const scopeControl = toolbar.createDiv({ cls: 'sgc-scope-control' });
      const scopeOptions = [['current', 'Current note'], ['folder', 'Folder'], ['all', 'All files']];
      const scopePicker = this.createToolbarPicker(scopeControl, {
        cls: 'sgc-scope-picker',
        ariaLabel: 'Timeline scope',
        options: scopeOptions,
        value: this.viewScope,
        onSelect: async (value) => {
          this.viewScope = value;
          if (this.viewScope === 'current') this.currentFilePath = this.plugin.getCurrentMarkdownPath() || this.currentFilePath;
          this.updateTabTitle();
          syncFolderVisibility();
          this.scrollState.initialized = false;
          this.scrollState.anchorDay = null;
          await this.persistViewState();
          await this.refresh();
          if (this.viewScope === 'folder') folderInput.focus();
        },
      });
      const folderInput = scopeControl.createEl('input', {
        cls: 'sgc-folder-input',
        type: 'text',
        placeholder: 'Folder/path',
        value: this.viewFolderPath || '',
        attr: { 'aria-label': 'Folder path', title: 'Folder path (includes subfolders)' },
      });
      const syncFolderVisibility = () => folderInput.toggleClass('is-hidden', this.viewScope !== 'folder');
      syncFolderVisibility();
      const commitFolder = async (value = folderInput.value) => {
        const next = normalizeFolderPath(value);
        folderInput.value = next;
        if (next === this.viewFolderPath) return;
        this.viewFolderPath = next;
        this.updateTabTitle();
        this.scrollState.initialized = false;
        this.scrollState.anchorDay = null;
        await this.persistViewState();
        await this.refresh();
      };
      folderInput.addEventListener('change', () => void commitFolder());
      folderInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); void commitFolder(); folderInput.blur(); }
      });
      this.inputSuggests.push(new FolderPathSuggest(this.app, folderInput));

      const groupControl = toolbar.createDiv({ cls: 'sgc-group-control' });
      groupControl.createSpan({ cls: 'sgc-control-label', text: 'Grouping' });
      const groupOptions = [['source', 'Source Note'], ['heading2', 'Lv 2 Heading / Kanban Column'], ['heading3', 'Lv 3 Heading / Kanban Lane'], ['priority', 'Priority'], ['none', 'None']];
      this.createToolbarPicker(groupControl, {
        cls: 'sgc-group-picker',
        ariaLabel: 'Timeline lanes',
        title: 'Group timeline rows into lanes',
        options: groupOptions,
        value: this.groupBy,
        onSelect: async (value) => {
          this.groupBy = value;
          await this.persistViewState();
          await this.render();
        },
      });

      const colorControl = toolbar.createDiv({ cls: 'sgc-color-control' });
      colorControl.createSpan({ cls: 'sgc-control-label', text: 'Color' });
      const colorOptions = [['status', 'Status'], ['priority', 'Priority Tag'], ['nonpriority', 'First Non-Priority Tag']];
      this.createToolbarPicker(colorControl, {
        cls: 'sgc-color-picker',
        ariaLabel: 'Task bar colors',
        title: 'Choose how task bars are colored',
        options: colorOptions,
        value: this.barColorMode,
        onSelect: async (value) => {
          this.barColorMode = value;
          this.tagColorCache.clear();
          await this.persistViewState();
          await this.render();
        },
      });

      const namesBtn = toolbar.createEl('button', {
        cls: `sgc-icon-button${this.showNames ? ' is-active' : ''}`,
        attr: {
          'aria-label': this.showNames ? 'Hide left task list' : 'Show left task list',
          title: this.showNames ? 'Hide left task list' : 'Show left task list',
          'aria-pressed': this.showNames ? 'true' : 'false',
        },
      });
      setIcon(namesBtn, 'panel-left');
      namesBtn.addEventListener('click', async () => {
        this.showNames = !this.showNames;
        await this.persistViewState();
        await this.render();
      });

      const checkedBtn = toolbar.createEl('button', {
        cls: `sgc-icon-button${this.showDone ? ' is-active' : ''}`,
        attr: {
          'aria-label': this.showDone ? 'Hide checked tasks' : 'Show checked tasks',
          title: this.showDone ? 'Hide checked tasks' : 'Show checked tasks',
          'aria-pressed': this.showDone ? 'true' : 'false',
        },
      });
      setIcon(checkedBtn, 'circle-check');
      checkedBtn.addEventListener('click', async () => {
        this.showDone = !this.showDone;
        await this.persistViewState();
        await this.refresh();
      });

      const spacer = toolbar.createSpan({ cls: 'sgc-toolbar-spacer' });
      spacer.setAttr('aria-hidden', 'true');
      const refreshBtn = toolbar.createEl('button', { cls: 'sgc-icon-button', attr: { 'aria-label': 'Refresh', title: 'Refresh' } });
      setIcon(refreshBtn, 'refresh-cw');
      refreshBtn.addEventListener('click', () => void this.refresh());
    }

    const chartHost = root.createDiv({ cls: 'sgc-chart-host' });
    // Keep the header-sized visual slot separate from the actual control so
    // only the small padded icon button is interactive/hoverable.
    const controlsToggleSlot = chartHost.createDiv({ cls: 'sgc-controls-toggle-slot' });
    const controlsToggle = controlsToggleSlot.createEl('button', {
      cls: `sgc-controls-toggle${this.toolbarVisible ? ' is-open' : ''}`,
      attr: {
        'aria-label': this.toolbarVisible ? 'Hide timeline controls' : 'Show timeline controls',
        title: this.toolbarVisible ? 'Hide timeline controls' : 'Show timeline controls',
        'aria-expanded': this.toolbarVisible ? 'true' : 'false',
      },
    });
    setIcon(controlsToggle, 'sliders-horizontal');
    controlsToggle.addEventListener('click', async () => {
      this.toolbarVisible = !this.toolbarVisible;
      await this.persistViewState();
      await this.render();
    });

    if (!this.tasks || this.tasks.length === 0) {
      const empty = chartHost.createDiv({ cls: 'sgc-empty' });
      const icon = empty.createDiv({ cls: 'sgc-empty-icon' });
      setIcon(icon, 'calendar-range');
      empty.createDiv({ cls: 'sgc-empty-title', text: 'No dated tasks found' });
      empty.createDiv({ cls: 'sgc-empty-sub', text: 'Add a date such as @{2026-10-10} to a checkbox task in the selected note.' });
      if (this.plugin.settings.showTaskList) this.renderTaskList(root);
      return;
    }

    this.renderChart(chartHost, renderEpoch);
    if (this.plugin.settings.showTaskList) this.renderTaskList(root);
  }

  renderTaskList(root) {
    const panel = root.createDiv({ cls: 'sgc-task-panel' });
    const columns = [
      { title: 'Unchecked', tasks: (this.allTasks || []).filter(t => !t.checked) },
      { title: 'Checked', tasks: (this.allTasks || []).filter(t => t.checked) },
    ];
    for (const col of columns) {
      const c = panel.createDiv({ cls: 'sgc-task-column' });
      c.createDiv({ cls: 'sgc-task-column-title', text: col.title });
      const list = c.createDiv({ cls: 'sgc-task-column-list' });
      for (const task of col.tasks) {
        const row = list.createDiv({ cls: 'sgc-task-panel-row' });
        void this.renderMarkdownLabel(task, row);
        row.addEventListener('dblclick', () => void this.openSource(task));
      }
    }
  }

  buildTimelineLayout(tasks) {
    // Row geometry is strategy-agnostic: each grouping mode only decides the
    // lane key/label for a task. This keeps future grouping strategies cheap.
    if (this.groupBy === 'none') {
      return tasks.map(task => ({ type: 'task', task, height: ROW_HEIGHT }));
    }

    // A source-note lane is redundant in Current-note scope, but heading lanes
    // remain useful there (especially for Kanban columns/swimlanes).
    if (this.groupBy === 'source' && this.viewScope === 'current') {
      return tasks.map(task => ({ type: 'task', task, height: ROW_HEIGHT }));
    }

    const groups = new Map();
    const groupForTask = (task) => {
      if (this.groupBy === 'heading2') {
        const headingText = String(task.heading2 || '').trim();
        const label = headingLaneLabel(headingText, 2);
        return { key: `h2:${label}`, label, path: label, headingLevel: 2, headingText };
      }
      if (this.groupBy === 'heading3') {
        const headingText = String(task.heading3 || '').trim();
        const label = headingLaneLabel(headingText, 3);
        return { key: `h3:${label}`, label, path: label, headingLevel: 3, headingText };
      }
      if (this.groupBy === 'priority') {
        return priorityLaneInfo(task.priority);
      }
      return {
        key: task.file.path,
        label: task.file.basename || task.file.name || task.file.path,
        path: task.file.path,
      };
    };

    for (const task of tasks) {
      const info = groupForTask(task);
      if (!groups.has(info.key)) groups.set(info.key, { ...info, tasks: [] });
      groups.get(info.key).tasks.push(task);
    }

    const rows = [];
    const orderedGroups = Array.from(groups.values());
    if (this.groupBy === 'priority') {
      orderedGroups.sort((a, b) => (a.order || 99) - (b.order || 99));
    }
    for (const group of orderedGroups) {
      const collapsed = this.collapsedLanes.has(group.key);
      rows.push({ type: 'lane', group, collapsed, height: LANE_HEIGHT });
      if (!collapsed) {
        for (const task of group.tasks) rows.push({ type: 'task', task, laneKey: group.key, height: ROW_HEIGHT });
      }
    }
    return rows;
  }

  async toggleLane(key) {
    if (this.collapsedLanes.has(key)) this.collapsedLanes.delete(key);
    else this.collapsedLanes.add(key);
    await this.persistViewState();
    await this.render();
  }

  renderChart(host, renderEpoch) {
    const tasks = this.tasks;
    const zoom = this.viewZoom;
    const spec = zoomSpec(zoom);
    let min = tasks[0].start, max = tasks[0].end;
    for (const t of tasks) {
      if (dayNumber(t.start) < dayNumber(min)) min = t.start;
      if (dayNumber(t.end) > dayNumber(max)) max = t.end;
    }
    const leftOffset = this.showNames ? LABEL_WIDTH : CONTROL_GUTTER;

    // Performance-first drag reserve: pre-generate roughly one visible
    // timeline-width on either side of the task-derived range. This gives
    // edge-scrolling room without creating an effectively infinite DOM. The
    // right edge can then grow in viewport-sized chunks only when a drag
    // actually approaches it.
    const hostWidth = Math.max(
      Number(host.clientWidth) || 0,
      Number(this.contentEl?.clientWidth) || 0,
      Number(host.getBoundingClientRect?.().width) || 0
    );
    const minimumTimelineWidth = Math.max(500, hostWidth - leftOffset);
    const viewportDays = Math.max(1, Math.ceil(minimumTimelineWidth / spec.pxPerDay));
    const sideBufferDays = Math.max(spec.pad, viewportDays);

    let start = addDays(min, -sideBufferDays);
    let end = addDays(max, sideBufferDays);
    let totalDays = Math.max(1, daysBetween(start, end) + 1);
    const minimumTimelineDays = Math.max(1, viewportDays);
    if (totalDays < minimumTimelineDays) {
      end = addDays(end, minimumTimelineDays - totalDays);
      totalDays = minimumTimelineDays;
    }
    let timelineWidth = Math.max(totalDays * spec.pxPerDay, minimumTimelineWidth);
    let canvasWidth = leftOffset + timelineWidth;
    const layoutRows = this.buildTimelineLayout(tasks);
    const bodyHeight = layoutRows.reduce((sum, row) => sum + row.height, 0);
    const canvasHeight = AXIS_HEIGHT + bodyHeight;

    const scroll = host.createDiv({ cls: 'sgc-scroll' });
    scroll.addEventListener('scroll', () => this.hideActiveTooltip(), { passive: true });
    const canvas = scroll.createDiv({ cls: 'sgc-canvas' });
    canvas.style.width = `${canvasWidth}px`;
    canvas.style.height = `${canvasHeight}px`;
    canvas.style.setProperty('--sgc-label-width', `${leftOffset}px`);
    canvas.style.setProperty('--sgc-px-day', `${spec.pxPerDay}px`);

    const axis = this.renderAxis(canvas, start, totalDays, spec, leftOffset, timelineWidth, zoom);

    // Extend only the trailing edge, and only on demand. Appending one viewport
    // at a time keeps the DOM bounded during normal use while allowing a drag
    // to continue past the originally generated date range. Left-side room is
    // provided by the pre-generated viewport reserve above, avoiding expensive
    // mid-drag reindexing of every positioned element.
    const extendTimelineRight = (minimumExtraPx = minimumTimelineWidth) => {
      const extraDays = Math.max(1, Math.ceil(minimumExtraPx / spec.pxPerDay));
      const fromDay = totalDays;
      totalDays += extraDays;
      end = addDays(end, extraDays);
      timelineWidth = Math.max(totalDays * spec.pxPerDay, minimumTimelineWidth);
      canvasWidth = leftOffset + timelineWidth;

      canvas.style.width = `${canvasWidth}px`;
      axis.style.width = `${timelineWidth}px`;
      canvas.querySelectorAll('.sgc-row, .sgc-lane-row').forEach(el => {
        el.style.width = `${canvasWidth}px`;
      });
      this.renderAxisRange(canvas, axis, start, fromDay, totalDays, spec, leftOffset, zoom);
    };

    const ensureDragBuffer = (direction) => {
      if (direction <= 0) return false;
      const remaining = scroll.scrollWidth - (scroll.scrollLeft + scroll.clientWidth);
      const threshold = Math.max(180, scroll.clientWidth * 0.6);
      if (remaining > threshold) return false;
      extendTimelineRight(Math.max(minimumTimelineWidth, scroll.clientWidth));
      return true;
    };

    const today = atStartOfDay(new Date());
    const todayX = leftOffset + daysBetween(start, today) * spec.pxPerDay;
    if (todayX >= leftOffset && todayX <= canvasWidth) {
      const line = canvas.createDiv({ cls: 'sgc-today-line' });
      line.style.left = `${todayX}px`;
      line.style.top = `${AXIS_HEIGHT}px`;
      line.style.height = `${bodyHeight}px`;
    }

    let y = AXIS_HEIGHT;
    let taskRowIndex = 0;
    for (const layoutRow of layoutRows) {
      if (layoutRow.type === 'lane') {
        const { group, collapsed } = layoutRow;
        const lane = canvas.createDiv({ cls: 'sgc-lane-row' });
        lane.style.top = `${y}px`;
        lane.style.left = '0';
        lane.style.width = `${canvasWidth}px`;
        lane.style.height = `${LANE_HEIGHT}px`;
        lane.dataset.laneKey = group.key;
        lane.title = group.path;

        const laneButton = lane.createEl('button', {
          cls: 'sgc-lane-title',
          attr: {
            type: 'button',
            'aria-expanded': collapsed ? 'false' : 'true',
            title: `${collapsed ? 'Expand' : 'Collapse'} ${group.label}`,
          },
        });
        const chevron = laneButton.createSpan({ cls: 'sgc-lane-chevron' });
        setIcon(chevron, collapsed ? 'chevron-right' : 'chevron-down');
        laneButton.createSpan({ cls: 'sgc-lane-name', text: group.label });
        laneButton.createSpan({ cls: 'sgc-lane-count', text: String(group.tasks.length) });
        laneButton.addEventListener('click', () => void this.toggleLane(group.key));
        this.attachHeadingLaneDropTarget(laneButton, group);
        y += layoutRow.height;
        continue;
      }

      const task = layoutRow.task;
      const row = canvas.createDiv({ cls: `sgc-row${taskRowIndex % 2 ? ' is-alt' : ''}` });
      row.style.top = `${y}px`;
      row.style.left = '0';
      row.style.width = `${canvasWidth}px`;
      row.style.height = `${ROW_HEIGHT}px`;

      const x = leftOffset + daysBetween(start, task.start) * spec.pxPerDay;

      if (this.showNames) {
        const label = row.createDiv({ cls: 'sgc-name-cell' });
        label.style.width = `${LABEL_WIDTH}px`;

        const nameContent = label.createDiv({ cls: 'sgc-name-content' });
        void this.renderMarkdownLabel(task, nameContent);

        const jumpBtn = label.createEl('button', {
          cls: 'sgc-jump-to-task',
          attr: {
            type: 'button',
            'aria-label': `Jump timeline to ${task.displayText || task.rawText || 'task'}`,
            title: 'Jump timeline to task',
          },
        });
        setIcon(jumpBtn, 'locate-fixed');
        jumpBtn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          this.hideActiveTooltip();
          const padding = 16;
          const target = Math.max(0, x - leftOffset - padding);
          scroll.scrollTo({ left: target, behavior: 'smooth' });
          this.scrollState.left = target;
          this.scrollState.anchorDay = dayNumber(start) + target / spec.pxPerDay;
          this.scrollState.initialized = true;
        });

        label.addEventListener('dblclick', e => {
          if (!e.target.closest('a,button')) void this.openSource(task);
        });
        this.attachHeadingLaneDragSource(label, task);
      }

      const width = Math.max((daysBetween(task.start, task.end) + 1) * spec.pxPerDay, 6);
      const tone = task.checked ? 'done' : dayNumber(task.end) < dayNumber(today) ? 'overdue' : dayNumber(task.start) <= dayNumber(today) ? 'active' : 'future';
      // Bar-color modes are mutually exclusive. In Priority Tag mode we do not
      // retain any of the status classes; tasks without #P1/#P2/#P3 therefore
      // use one neutral bar style rather than inheriting future/active/overdue/done.
      const barClass = this.barColorMode === 'status'
        ? `sgc-bar sgc-bar-${tone}`
        : 'sgc-bar sgc-bar-neutral';
      const bar = row.createDiv({ cls: barClass });
      bar.style.left = `${x}px`;
      bar.style.width = `${width}px`;
      bar.dataset.taskId = task.id;

      const startHandle = bar.createDiv({ cls: 'sgc-handle sgc-handle-start' });
      startHandle.setAttr('aria-label', 'Resize task start');
      const endHandle = bar.createDiv({ cls: 'sgc-handle sgc-handle-end' });
      endHandle.setAttr('aria-label', 'Resize task end');
      const label = bar.createDiv({ cls: 'sgc-bar-label' });
      if (task.checked) {
        const doneBadge = bar.createSpan({ cls: 'sgc-done-badge', attr: { 'aria-hidden': 'true' } });
        setIcon(doneBadge, 'check');
      }
      void this.renderMarkdownLabel(task, label).then(() => {
        // Tag-driven modes sample the actual rendered tag CSS from this label.
        // Priority mode then removes only #P1/#P2/#P3 from the bar label; the
        // left task list always keeps the complete task text unchanged.
        this.applyTaskBarColor(bar, task, label);
        if (this.barColorMode === 'priority') this.stripPriorityTagsFromBarLabel(label);
        this.positionBarLabel(label, width);
      });
      this.attachBarTooltip(bar, task);
      bar.addEventListener('dblclick', e => { if (!e.target.closest('a')) void this.openSource(task); });
      this.attachDrag(bar, task, startHandle, endHandle, spec.pxPerDay, scroll, leftOffset, ensureDragBuffer, start);

      y += layoutRow.height;
      taskRowIndex++;
    }

    const captureScrollState = () => {
      // Ignore callbacks belonging to a render that has already been replaced.
      // Without this guard, an old detached scroll element can report scrollLeft
      // 0 from its pending RAF and overwrite the preserved date anchor, making
      // the current timeline jump to the beginning of the generated range.
      if (renderEpoch !== this.renderEpoch || !scroll.isConnected) return;
      this.scrollState.left = scroll.scrollLeft;
      this.scrollState.top = scroll.scrollTop;
      // Preserve the *date* at the visible left edge of the timeline rather
      // than only the raw pixel offset. The generated range can move whenever
      // a dragged task becomes the new earliest/latest task; restoring a stale
      // scrollLeft after that range shift is what caused the viewport to jump
      // into newly generated space and leave the dragged bar behind.
      this.scrollState.anchorDay = dayNumber(start) + scroll.scrollLeft / spec.pxPerDay;
      this.scrollState.initialized = true;
    };

    scroll.addEventListener('scroll', captureScrollState, { passive: true });

    requestAnimationFrame(() => {
      // A newer render may have replaced this DOM before this frame executes.
      // Never let a stale render restore/capture viewport state.
      if (renderEpoch !== this.renderEpoch || !scroll.isConnected) return;
      if (this.scrollState.initialized) {
        const maxScroll = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
        let restoreLeft = this.scrollState.left;
        if (Number.isFinite(this.scrollState.anchorDay)) {
          restoreLeft = (this.scrollState.anchorDay - dayNumber(start)) * spec.pxPerDay;
        }
        scroll.scrollLeft = Math.min(maxScroll, Math.max(0, restoreLeft));
        scroll.scrollTop = Math.max(0, this.scrollState.top);
        captureScrollState();
        return;
      }
      const todayTarget = Math.max(0, todayX - scroll.clientWidth * 0.45);
      const firstTarget = Math.max(0, leftOffset + daysBetween(start, min) * spec.pxPerDay - scroll.clientWidth * 0.3);
      scroll.scrollLeft = todayX > leftOffset && todayX < canvasWidth ? todayTarget : firstTarget;
      captureScrollState();
    });
  }

  isTransparentCssColor(value) {
    const v = String(value || '').trim().toLowerCase();
    if (!v || v === 'transparent') return true;
    if (/^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(v)) return true;
    if (/^rgb\(0 0 0 \/ 0(?:\.0+)?\)$/.test(v)) return true;
    return false;
  }

  renderedTagBackground(tagEl) {
    if (!tagEl) return '';
    try {
      const style = getComputedStyle(tagEl);
      const background = String(style.backgroundColor || '').trim();
      if (!this.isTransparentCssColor(background)) return background;

      // Some tag-color systems route their value through Obsidian's tag CSS
      // custom property while leaving background-color transparent until a
      // more specific selector applies. Reusing the resolved property keeps us
      // compatible with themes/snippets without reading another plugin's state.
      const variable = String(style.getPropertyValue('--tag-background') || '').trim();
      if (variable) return variable;

      // Last-resort compatibility for schemes that color only the tag text.
      const foreground = String(style.color || '').trim();
      if (foreground) return foreground;
    } catch (_) {}
    return '';
  }

  applyTaskBarColor(bar, task, renderedLabel) {
    if (!bar || !task || !renderedLabel) return;
    if (this.barColorMode !== 'priority' && this.barColorMode !== 'nonpriority') return;

    let tagEl = null;
    let cacheKey = '';

    try {
      const tags = Array.from(renderedLabel.querySelectorAll('a.tag, .tag'));

      if (this.barColorMode === 'priority') {
        const priority = Number(task.priority);
        if (![1, 2, 3].includes(priority)) return; // no priority => neutral bar
        cacheKey = `#p${priority}`;
        tagEl = tags.find(el =>
          String(el.textContent || '').trim().toLowerCase() === cacheKey
        ) || null;
      } else {
        // DOM order follows the Markdown task text, so this is literally the
        // first rendered tag that is not one of the canonical priority tags.
        tagEl = tags.find(el => {
          const text = String(el.textContent || '').trim();
          return /^#\S+/.test(text) && !/^#p[123]$/i.test(text);
        }) || null;
        if (!tagEl) return; // no eligible tag => neutral bar
        cacheKey = String(tagEl.textContent || '').trim().toLowerCase();
      }
    } catch (_) {}

    if (!tagEl || !cacheKey) return;

    const cached = this.tagColorCache.get(cacheKey);
    if (cached) {
      bar.style.setProperty('--sgc-bar-custom', cached);
      bar.addClass('sgc-bar-custom-color');
      return;
    }

    // Sample the *actual tag already rendered inside this Gantt*. The source
    // note does not need to be open: MarkdownRenderer creates the tag DOM here,
    // while theme/snippet/tag-color-plugin CSS is global and therefore applies
    // to this rendered copy exactly as it does in a note.
    const color = this.renderedTagBackground(tagEl);
    if (!color) return;
    this.tagColorCache.set(cacheKey, color);
    bar.style.setProperty('--sgc-bar-custom', color);
    bar.addClass('sgc-bar-custom-color');
  }

  stripPriorityTagsFromBarLabel(container) {
    if (!container) return;
    try {
      const priorityTag = /^#p[123]$/i;
      container.querySelectorAll('a.tag, .tag').forEach(el => {
        if (priorityTag.test(String(el.textContent || '').trim())) el.remove();
      });
      // Remove whitespace-only fragments left around stripped tag pills without
      // touching the actual Markdown structure or non-priority tags.
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        node.nodeValue = String(node.nodeValue || '').replace(/[ \t]{2,}/g, ' ');
      }
    } catch (_) {}
  }

  positionBarLabel(label, barWidth) {
    requestAnimationFrame(() => {
      if (!label.isConnected) return;
      const bar = label.closest('.sgc-bar');
      label.removeClass('sgc-bar-label-outside');
      bar?.removeClass('sgc-label-outside');
      label.style.removeProperty('--sgc-short-label-width');

      // The user-configured preview width doubles as the switching threshold:
      // below it, place a fixed-width preview beside the bar; once the bar has
      // that much usable room, keep the label on the bar and truncate there.
      // This prevents very long task titles from remaining outside indefinitely.
      const available = Math.max(0, barWidth - 14);
      const preview = Math.max(80, Math.min(600, Number(this.plugin.settings.shortBarLabelWidth) || 220));
      if (available < preview) {
        label.style.setProperty('--sgc-short-label-width', `${preview}px`);
        label.addClass('sgc-bar-label-outside');
        bar?.addClass('sgc-label-outside');
      }
    });
  }


  headingLaneDragLevel() {
    if (this.groupBy === 'heading2') return 2;
    if (this.groupBy === 'heading3') return 3;
    return 0;
  }

  clearHeadingLaneDragVisuals() {
    try {
      this.contentEl?.querySelectorAll?.('.is-heading-drag-source').forEach(el => el.removeClass('is-heading-drag-source'));
      this.contentEl?.querySelectorAll?.('.is-heading-drop-target').forEach(el => el.removeClass('is-heading-drop-target'));
    } catch (_) {}
  }

  attachHeadingLaneDragSource(label, task) {
    const level = this.headingLaneDragLevel();
    if (!level || !label || !task) return;
    label.addClass('sgc-heading-drag-source-enabled');
    label.setAttr('draggable', 'true');

    label.addEventListener('dragstart', event => {
      if (event.target?.closest?.('a,button')) {
        event.preventDefault();
        return;
      }
      this.hideActiveTooltip();
      this.headingLaneDragTask = task;
      this.clearHeadingLaneDragVisuals();
      label.addClass('is-heading-drag-source');
      try {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', task.id || task.file?.path || 'smart-gantt-task');
      } catch (_) {}
    });

    label.addEventListener('dragend', () => {
      this.headingLaneDragTask = null;
      this.clearHeadingLaneDragVisuals();
    });
  }

  attachHeadingLaneDropTarget(laneButton, group) {
    const level = this.headingLaneDragLevel();
    if (!level || !laneButton || !group || group.headingLevel !== level || !String(group.headingText || '').trim()) return;

    const canAccept = () => {
      const task = this.headingLaneDragTask;
      if (!task) return false;
      const current = level === 2 ? String(task.heading2 || '').trim() : String(task.heading3 || '').trim();
      return current !== String(group.headingText || '').trim();
    };

    laneButton.addEventListener('dragover', event => {
      if (!canAccept()) return;
      event.preventDefault();
      try { event.dataTransfer.dropEffect = 'move'; } catch (_) {}
      laneButton.addClass('is-heading-drop-target');
    });
    laneButton.addEventListener('dragenter', event => {
      if (!canAccept()) return;
      event.preventDefault();
      laneButton.addClass('is-heading-drop-target');
    });
    laneButton.addEventListener('dragleave', event => {
      if (event.relatedTarget && laneButton.contains(event.relatedTarget)) return;
      laneButton.removeClass('is-heading-drop-target');
    });
    laneButton.addEventListener('drop', event => {
      if (!canAccept()) return;
      event.preventDefault();
      event.stopPropagation();
      const task = this.headingLaneDragTask;
      this.headingLaneDragTask = null;
      this.clearHeadingLaneDragVisuals();
      void this.moveTaskToHeadingLane(task, level, String(group.headingText || '').trim());
    });
  }

  async moveTaskToHeadingLane(task, level, targetHeading) {
    if (!task || ![2, 3].includes(level) || !targetHeading) return;
    if (this.headingLaneDragLevel() !== level) return;

    const file = this.app.vault.getAbstractFileByPath(task.file?.path || '');
    if (!(file instanceof TFile) || file.extension !== 'md') {
      new Notice('Task move cancelled: source note is no longer available.');
      return;
    }

    const currentHeading = level === 2 ? String(task.heading2 || '').trim() : String(task.heading3 || '').trim();
    if (currentHeading === targetHeading) return;

    const outcome = { moved: false, reason: '' };
    const transform = (text) => {
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = text.split(/\r?\n/);
      const sourceIndex = findSafeTaskLineIndex(lines, task);
      if (sourceIndex < 0) {
        outcome.reason = 'Task move cancelled: the original task line changed or is ambiguous. Refresh the timeline and try again.';
        return text;
      }
      if (leadingIndentWidth(lines[sourceIndex]) > 0) {
        outcome.reason = 'Task move cancelled: indented/nested tasks are not moved automatically.';
        return text;
      }
      if (hasImmediateIndentedChild(lines, sourceIndex)) {
        outcome.reason = 'Task move cancelled: this task has indented child content. Smart Gantt will not split a multi-line task automatically.';
        return text;
      }

      const headings = scanMarkdownHeadings(lines);
      const matches = headings.filter(h => h.level === level && String(h.text || '').trim() === targetHeading);
      if (matches.length !== 1) {
        outcome.reason = matches.length === 0
          ? `Task move cancelled: ${'#'.repeat(level)} ${targetHeading} does not exist in ${file.basename}.`
          : `Task move cancelled: ${file.basename} contains more than one ${'#'.repeat(level)} ${targetHeading} heading.`;
        return text;
      }

      const target = matches[0];
      let boundary = lines.length;
      for (const h of headings) {
        if (h.index > target.index && h.level <= level) { boundary = h.index; break; }
      }

      // Insert at the bottom of the target heading section, but before trailing
      // blank lines and before the next same-or-higher heading. This preserves
      // the task line byte-for-byte and gives a predictable first implementation.
      let insertAt = boundary;
      while (insertAt > target.index + 1 && !String(lines[insertAt - 1] || '').trim()) insertAt--;

      const movedLine = lines[sourceIndex];
      lines.splice(sourceIndex, 1);
      if (sourceIndex < insertAt) insertAt--;
      insertAt = Math.max(target.index + 1 - (sourceIndex < target.index ? 1 : 0), Math.min(insertAt, lines.length));
      lines.splice(insertAt, 0, movedLine);

      outcome.moved = true;
      return lines.join(eol);
    };

    try {
      if (typeof this.app.vault.process === 'function') {
        await this.app.vault.process(file, transform);
      } else {
        const current = await this.app.vault.read(file);
        const next = transform(current);
        if (outcome.moved) await this.app.vault.modify(file, next);
      }
    } catch (error) {
      console.error('Smart Gantt: failed to move task between heading lanes', error);
      new Notice(`Task move failed: ${error?.message || error}`);
      return;
    }

    if (!outcome.moved) {
      if (outcome.reason) new Notice(outcome.reason);
      return;
    }
    await this.refresh();
  }

  closeActivePicker() {
    const active = this.activePicker;
    if (!active) return;
    this.activePicker = null;
    try { active.cleanup?.(); } catch (_) {}
    try { active.anchor?.removeClass('is-open'); } catch (_) {}
    try { if (active.popup?.isConnected) active.popup.remove(); } catch (_) {}
  }

  createToolbarPicker(parent, { cls = '', ariaLabel = '', title = '', options = [], value, onSelect }) {
    const anchor = parent.createEl('button', {
      cls: `sgc-picker ${cls}`.trim(),
      attr: {
        type: 'button',
        'aria-label': ariaLabel || title || 'Choose option',
        title: title || ariaLabel || '',
        'aria-haspopup': 'listbox',
        'aria-expanded': 'false',
      },
    });
    const labelEl = anchor.createSpan({ cls: 'sgc-picker-label' });
    const icon = anchor.createSpan({ cls: 'sgc-picker-chevron' });
    setIcon(icon, 'chevron-down');

    const getLabel = (selected) => options.find(([v]) => v === selected)?.[1] || String(selected || '');
    let currentValue = value;
    const updateAnchor = () => { labelEl.setText(getLabel(currentValue)); };
    updateAnchor();

    const open = () => {
      if (this.activePicker?.anchor === anchor) {
        this.closeActivePicker();
        return;
      }
      this.closeActivePicker();
      this.hideActiveTooltip();

      const popup = document.createElement('div');
      popup.className = 'sgc-picker-popup';
      popup.setAttribute('role', 'listbox');
      popup.setAttribute('aria-label', ariaLabel || title || 'Options');

      for (const [optionValue, optionLabel] of options) {
        const item = popup.createEl('button', {
          cls: `sgc-picker-option${optionValue === currentValue ? ' is-selected' : ''}`,
          text: optionLabel,
          attr: {
            type: 'button',
            role: 'option',
            'aria-selected': optionValue === currentValue ? 'true' : 'false',
          },
        });
        if (optionValue === currentValue) {
          const check = item.createSpan({ cls: 'sgc-picker-check' });
          setIcon(check, 'check');
        }
        item.addEventListener('click', async (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (optionValue === currentValue) {
            this.closeActivePicker();
            return;
          }
          currentValue = optionValue;
          updateAnchor();
          this.closeActivePicker();
          try { await onSelect?.(optionValue); } catch (err) { console.error('Smart Gantt picker change failed', err); }
        });
      }

      document.body.appendChild(popup);
      anchor.addClass('is-open');
      anchor.setAttr('aria-expanded', 'true');

      const position = () => {
        if (!popup.isConnected || !anchor.isConnected) return;
        const rect = anchor.getBoundingClientRect();
        const gap = 6;
        popup.style.minWidth = `${Math.max(rect.width, 140)}px`;
        popup.style.maxWidth = `${Math.min(360, Math.max(rect.width, 240))}px`;
        popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8))}px`;
        const below = rect.bottom + gap;
        const roomBelow = window.innerHeight - below - 8;
        const popupHeight = popup.offsetHeight;
        popup.style.top = `${roomBelow >= popupHeight ? below : Math.max(8, rect.top - popupHeight - gap)}px`;
      };
      position();

      const onDocPointer = (event) => {
        if (anchor.contains(event.target) || popup.contains(event.target)) return;
        this.closeActivePicker();
      };
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.closeActivePicker();
          anchor.focus();
        }
      };
      const onResize = () => position();
      document.addEventListener('pointerdown', onDocPointer, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', onResize, { passive: true });
      window.addEventListener('scroll', onResize, true);

      this.activePicker = {
        anchor,
        popup,
        cleanup: () => {
          anchor.setAttr('aria-expanded', 'false');
          document.removeEventListener('pointerdown', onDocPointer, true);
          document.removeEventListener('keydown', onKey, true);
          window.removeEventListener('resize', onResize);
          window.removeEventListener('scroll', onResize, true);
        },
      };
    };

    anchor.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      open();
    });
    anchor.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return anchor;
  }

  hideActiveTooltip() {
    const tooltip = this.activeTooltip;
    if (!tooltip) return;
    this.activeTooltip = null;
    try { tooltip.removeClass('is-visible'); } catch (_) {}
    try { if (tooltip.isConnected) tooltip.remove(); } catch (_) {}
  }

  attachBarTooltip(bar, task) {
    // Tooltips are appended to document.body so they can float above Obsidian
    // panes. Keep exactly one active tooltip per Gantt view and explicitly
    // destroy it whenever the owning bar can disappear (drag/rerender/scroll).
    let tooltip = null;

    const position = (event) => {
      if (!tooltip || !tooltip.isConnected) return;
      const gap = 12;
      let left = event.clientX + gap;
      let top = event.clientY + gap;
      const rect = tooltip.getBoundingClientRect();
      if (left + rect.width + 8 > window.innerWidth) left = Math.max(8, event.clientX - rect.width - gap);
      if (top + rect.height + 8 > window.innerHeight) top = Math.max(8, event.clientY - rect.height - gap);
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    };

    const show = (event) => {
      this.hideActiveTooltip();

      tooltip = document.createElement('div');
      tooltip.className = 'sgc-tooltip';
      tooltip.setAttribute('role', 'tooltip');

      if (this.viewScope !== 'current') {
        const source = tooltip.createDiv({ cls: 'sgc-tooltip-source' });
        source.textContent = task.file.basename || task.file.name || task.file.path;
      }
      tooltip.createDiv({ cls: 'sgc-tooltip-dates', text: `${isoDate(task.start)} → ${isoDate(task.end)}` });
      tooltip.createDiv({ cls: 'sgc-tooltip-hint', text: 'Double-click to locate task' });

      document.body.appendChild(tooltip);
      this.activeTooltip = tooltip;
      tooltip.addClass('is-visible');
      position(event);
    };

    const hide = () => {
      if (tooltip && this.activeTooltip === tooltip) this.hideActiveTooltip();
      else if (tooltip?.isConnected) tooltip.remove();
      tooltip = null;
    };

    bar.addEventListener('mouseenter', show);
    bar.addEventListener('mousemove', position);
    bar.addEventListener('mouseleave', hide);
    bar.addEventListener('pointerdown', hide);
    bar.setAttr('aria-label', [
      this.viewScope !== 'current' ? (task.file.basename || task.file.name || task.file.path) : null,
      `${isoDate(task.start)} to ${isoDate(task.end)}`,
      'Double-click to locate task',
    ].filter(Boolean).join('. '));
  }

  renderAxis(canvas, start, totalDays, spec, leftOffset, timelineWidth, zoom) {
    const axis = canvas.createDiv({ cls: 'sgc-axis' });
    axis.style.left = `${leftOffset}px`;
    axis.style.width = `${timelineWidth}px`;
    axis.style.height = `${AXIS_HEIGHT}px`;
    this.renderAxisRange(canvas, axis, start, 0, totalDays, spec, leftOffset, zoom);
    return axis;
  }

  renderAxisRange(canvas, axis, start, fromDay, toDay, spec, leftOffset, zoom) {
    for (let i = fromDay; i < toDay; i++) {
      const d = addDays(start, i);
      const prev = i > 0 ? addDays(start, i - 1) : null;
      const x = i * spec.pxPerDay;
      const monthKey = `${d.getFullYear()}-${d.getMonth()}`;
      const prevMonthKey = prev ? `${prev.getFullYear()}-${prev.getMonth()}` : '';
      const monthBoundary = i === 0 || monthKey !== prevMonthKey;

      if (zoom === 'quarter') {
        const quarter = Math.floor(d.getMonth() / 3) + 1;
        const prevQuarter = prev ? Math.floor(prev.getMonth() / 3) + 1 : null;
        const quarterBoundary = i === 0 || !prev || prev.getFullYear() !== d.getFullYear() || prevQuarter !== quarter;
        if (quarterBoundary) {
          const major = axis.createDiv({ cls: 'sgc-month-label', text: `Q${quarter} ${d.getFullYear()}` });
          major.style.left = `${x + 5}px`;
        }
      } else if (monthBoundary) {
        const month = axis.createDiv({ cls: 'sgc-month-label', text: d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) });
        month.style.left = `${x + 4}px`;
      }

      const shouldTick = zoom === 'quarter' ? monthBoundary : i % spec.tick === 0;
      if (shouldTick) {
        const tick = axis.createDiv({ cls: 'sgc-axis-tick' });
        tick.style.left = `${x}px`;
        const label = tick.createSpan({ cls: 'sgc-axis-tick-label' });
        if (zoom === 'quarter') label.textContent = d.toLocaleDateString(undefined, { month: 'short' });
        else if (spec.tick === 1) label.textContent = String(d.getDate());
        else if (spec.tick <= 7) label.textContent = `${d.getDate()} ${d.toLocaleDateString(undefined, { month: 'short' })}`;
        else label.textContent = d.toLocaleDateString(undefined, { month: 'short' });
      }

      if (d.getDay() === 0 || d.getDay() === 6) {
        const shade = canvas.createDiv({ cls: 'sgc-weekend' });
        shade.style.left = `${leftOffset + x}px`;
        shade.style.top = `${AXIS_HEIGHT}px`;
        shade.style.width = `${spec.pxPerDay}px`;
        shade.style.height = `calc(100% - ${AXIS_HEIGHT}px)`;
      }
    }
  }

  attachDrag(bar, task, startHandle, endHandle, pxPerDay, scroll, leftOffset, ensureDragBuffer, timelineStart) {
    const begin = (event, mode) => {
      if (event.button !== 0) return;
      this.hideActiveTooltip();
      if (event.target.closest('a')) return;
      event.preventDefault();
      event.stopPropagation();

      const pointerId = event.pointerId;
      const originX = event.clientX;
      const originScrollLeft = scroll.scrollLeft;
      const originalLeft = parseFloat(bar.style.left) || 0;
      const originalWidth = parseFloat(bar.style.width) || pxPerDay;
      const originalStart = task.start;
      const originalEnd = task.end;
      let delta = 0;
      let lastClientX = event.clientX;
      let raf = 0;
      let active = true;
      let lastFrameTime = performance.now();

      bar.classList.add('is-dragging');
      try { bar.setPointerCapture(pointerId); } catch (_) {}

      const edgeVelocity = (clientX) => {
        const rect = scroll.getBoundingClientRect();
        const edgeZone = 88;
        const timelineLeft = Math.min(rect.right, rect.left + leftOffset);
        const timelineRight = rect.right;
        let proximity = 0;
        let direction = 0;

        if (clientX < timelineLeft + edgeZone) {
          proximity = Math.min(1, Math.max(0, (timelineLeft + edgeZone - clientX) / edgeZone));
          direction = -1;
        } else if (clientX > timelineRight - edgeZone) {
          proximity = Math.min(1, Math.max(0, (clientX - (timelineRight - edgeZone)) / edgeZone));
          direction = 1;
        }
        if (!direction) return 0;

        // Quadratic acceleration avoids the classic fixed-step 'jump' when the
        // pointer first enters the edge zone, while still becoming fast near
        // the actual viewport boundary. Units are CSS pixels per second.
        return direction * 900 * proximity * proximity;
      };

      const applyGeometry = () => {
        const rawDeltaPx = lastClientX - originX + (scroll.scrollLeft - originScrollLeft);

        if (mode === 'move') {
          delta = Math.round(rawDeltaPx / pxPerDay);
          bar.style.transform = `translate3d(${rawDeltaPx}px, 0, 0)`;
          return;
        }

        if (mode === 'start') {
          const maxPx = Math.max(0, originalWidth - pxPerDay);
          const clampedPx = Math.min(rawDeltaPx, maxPx);
          delta = Math.min(Math.round(clampedPx / pxPerDay), daysBetween(originalStart, originalEnd));
          bar.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
          bar.style.width = `${Math.max(pxPerDay, originalWidth - clampedPx)}px`;
          return;
        }

        const minPx = -Math.max(0, originalWidth - pxPerDay);
        const clampedPx = Math.max(rawDeltaPx, minPx);
        delta = Math.max(Math.round(clampedPx / pxPerDay), -daysBetween(originalStart, originalEnd));
        bar.style.width = `${Math.max(pxPerDay, originalWidth + clampedPx)}px`;
      };

      const frame = (now) => {
        raf = 0;
        if (!active) return;

        const dt = Math.min(24, Math.max(1, now - lastFrameTime));
        lastFrameTime = now;
        const velocity = edgeVelocity(lastClientX);
        let moved = 0;

        if (velocity) {
          if (velocity > 0 && typeof ensureDragBuffer === 'function') ensureDragBuffer(1);
          const before = scroll.scrollLeft;
          const maxScroll = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
          const next = Math.min(maxScroll, Math.max(0, before + velocity * (dt / 1000)));
          scroll.scrollLeft = next;
          moved = scroll.scrollLeft - before;
          if (moved) {
            this.scrollState.left = scroll.scrollLeft;
            this.scrollState.top = scroll.scrollTop;
            this.scrollState.anchorDay = dayNumber(timelineStart) + scroll.scrollLeft / pxPerDay;
            this.scrollState.initialized = true;
          }
        }

        // One geometry update per animation frame. Pointer events only update
        // the target coordinate, so scrolling and dragging cannot race each
        // other and produce alternating forward/backward jumps.
        applyGeometry();

        // Keep the loop alive on the left as long as there is already-generated
        // timeline space to scroll through. The previous v22 condition could stop
        // after a zero-distance first frame for negative velocity, which made left
        // edge scrolling appear completely dead while right scrolling kept running.
        // Right scrolling may also grow the canvas, so it is always allowed to keep
        // requesting frames while the pointer remains in the edge zone.
        const canContinueAtEdge = velocity < 0 ? scroll.scrollLeft > 0 : velocity > 0;
        if (velocity && (moved || canContinueAtEdge)) raf = requestAnimationFrame(frame);
      };

      const scheduleFrame = () => {
        if (!raf) {
          lastFrameTime = performance.now();
          raf = requestAnimationFrame(frame);
        }
      };

      const stopFrame = () => {
        active = false;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
      };

      const move = (e) => {
        if (e.pointerId !== pointerId) return;
        lastClientX = e.clientX;
        scheduleFrame();
      };

      const finish = async (e) => {
        if (e.pointerId !== pointerId) return;
        // Capture the final pointer position even if pointerup arrived between
        // animation frames, then perform one final snap calculation.
        lastClientX = e.clientX;
        applyGeometry();
        // Capture the visible date window synchronously before the vault write
        // triggers a rerender. Relying only on the passive scroll event left a
        // small race where an older raw scrollLeft could be restored against a
        // newly shifted generated range.
        this.scrollState.left = scroll.scrollLeft;
        this.scrollState.top = scroll.scrollTop;
        this.scrollState.anchorDay = dayNumber(timelineStart) + scroll.scrollLeft / pxPerDay;
        this.scrollState.initialized = true;
        stopFrame();
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', finish);
        bar.removeEventListener('pointercancel', cancel);
        bar.classList.remove('is-dragging');
        try { bar.releasePointerCapture(pointerId); } catch (_) {}

        if (!delta) {
          bar.style.transform = '';
          bar.style.left = `${originalLeft}px`;
          bar.style.width = `${originalWidth}px`;
          return;
        }

        let newStart = originalStart, newEnd = originalEnd;
        if (mode === 'move') { newStart = addDays(originalStart, delta); newEnd = addDays(originalEnd, delta); }
        if (mode === 'start') newStart = addDays(originalStart, delta);
        if (mode === 'end') newEnd = addDays(originalEnd, delta);
        await this.commitTaskDates(task, newStart, newEnd);
      };

      const cancel = (e) => {
        if (e.pointerId !== pointerId) return;
        stopFrame();
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', finish);
        bar.removeEventListener('pointercancel', cancel);
        bar.classList.remove('is-dragging');
        try { bar.releasePointerCapture(pointerId); } catch (_) {}
        bar.style.transform = '';
        bar.style.left = `${originalLeft}px`;
        bar.style.width = `${originalWidth}px`;
      };

      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', finish);
      bar.addEventListener('pointercancel', cancel);
      scheduleFrame();
    };

    bar.addEventListener('pointerdown', e => {
      if (e.target === startHandle) return begin(e, 'start');
      if (e.target === endHandle) return begin(e, 'end');
      begin(e, 'move');
    });
  }

  async commitTaskDates(task, start, end) {
    const file = this.app.vault.getAbstractFileByPath(task.file.path);
    if (!file) return;
    // Keep the exact rewritten task line so a Relay/Kanban commit can update
    // the Gantt model optimistically without rereading the vault before the
    // TextFileView's debounced save has landed on disk.
    let updatedTaskLine = null;
    const modifyText = (text) => {
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      const lines = text.split(/\r?\n/);
      let idx = task.lineNo;
      if (lines[idx] !== task.originalLine) {
        const exact = lines.indexOf(task.originalLine);
        if (exact !== -1) idx = exact;
        else {
          const signature = stripDisplayDateTokens(task.content).replace(/[*_~`]/g, '').trim();
          let best = -1;
          for (let i = Math.max(0, task.lineNo - 20); i <= Math.min(lines.length - 1, task.lineNo + 20); i++) {
            const parsed = /^(\s*)[-*+]\s+\[[^\]]\]\s*(.*)$/.exec(lines[i]);
            if (parsed && stripDisplayDateTokens(parsed[2]).replace(/[*_~`]/g, '').trim() === signature) { best = i; break; }
          }
          if (best !== -1) idx = best;
        }
      }
      if (!lines[idx]) return text;
      const nextLine = applyDateChange(lines[idx], task, start, end);
      if (nextLine === lines[idx]) return text;
      lines[idx] = nextLine;
      updatedTaskLine = nextLine;
      return lines.join(eol);
    };
    try {
      // Relay/Kanban compatibility v2: an open Kanban is a TextFileView.
      // Relay 0.8.x can register custom text views as collaborative surfaces,
      // so the in-memory view is the important write boundary while it is open.
      // Updating the vault behind that view can leave Relay's live document
      // untouched even though the Markdown on disk changed.
      //
      // Therefore, when this exact board is open, mutate the Kanban view's own
      // text representation and ask that view to save it. This intentionally
      // follows the same TextFileView/requestSave path used by ordinary Kanban
      // state changes instead of bypassing the view through Vault.modify().
      // Everywhere else we retain the existing atomic Vault.process() path.
      const openKanbanLeaf = this.findOpenKanbanLeaf(file);
      const kanbanView = openKanbanLeaf?.view;
      let committedThroughKanbanView = false;

      if (kanbanView &&
          typeof kanbanView.getViewData === 'function' &&
          typeof kanbanView.setViewData === 'function') {
        try {
          const current = String(kanbanView.getViewData() ?? '');
          const updated = modifyText(current);

          if (updated !== current) {
            // false = update the existing view rather than treating this as a
            // destructive clear/reload. Kanban reparses the text into its board
            // state, then requestSave() runs its normal save/collaboration path.
            kanbanView.setViewData(updated, false);

            // setViewData/stateManager.setState are also the live signals used
            // by our v41 Kanban watcher. This change originated in Gantt itself,
            // and we already update/render the local task optimistically below,
            // so acknowledge this exact date state before the queued watcher runs.
            // Relay still receives the normal Kanban mutation/save signal; this
            // only prevents a redundant second Gantt render from echoing our own
            // change back into the timeline.
            this.plugin.acknowledgeKanbanLiveState(file, updated);

            if (typeof kanbanView.requestSave === 'function') {
              kanbanView.requestSave();
            } else if (typeof kanbanView.save === 'function') {
              await kanbanView.save(false);
            }
            committedThroughKanbanView = true;
          }
        } catch (viewErr) {
          console.warn('Smart Gantt: Kanban TextFileView commit failed; falling back to vault write.', viewErr);
        }
      }

      if (!committedThroughKanbanView) {
        if (typeof this.app.vault.process === 'function') {
          await this.app.vault.process(file, modifyText);
        } else {
          const current = await this.app.vault.read(file);
          const updated = modifyText(current);
          if (updated !== current) await this.app.vault.modify(file, updated);
        }
      }
      // Keep the local task object in lockstep with the text we just wrote.
      // This matters for the Kanban/Relay path because requestSave() is
      // intentionally debounced: an immediate vault reread can still return the
      // old line for a moment and make the bar visibly snap backwards.
      if (updatedTaskLine) {
        const optimistic = parseCheckboxLine(updatedTaskLine, task.lineNo, file, {
          heading2: task.heading2,
          heading3: task.heading3,
        });
        if (optimistic) Object.assign(task, optimistic);
      }
      task.start = atStartOfDay(start);
      task.end = atStartOfDay(end);

      if (committedThroughKanbanView) {
        // Render immediately from the already-updated in-memory task. The
        // eventual Kanban save still emits the normal vault modify event, whose
        // scheduled refresh reconciles us with disk a moment later. This keeps
        // Relay propagation while preserving the old drag smoothness.
        await this.render();
      } else {
        await this.refresh();
      }
    } catch (err) {
      console.error('Smart Gantt: failed to update task date', err);
      new Notice('Smart Gantt could not update this task date.');
      await this.refresh();
    }
  }

  async openSource(task) {
    const file = this.app.vault.getAbstractFileByPath(task.file.path);
    if (!file) return;

    // Kanban cards cannot be meaningfully "selected" without entering edit
    // mode. For a Kanban source file, prefer the board itself and use the
    // Kanban plugin's own search hotkey event to isolate the corresponding
    // card. If anything about that hand-off is unavailable, retain the normal
    // Markdown source navigation below as a safe fallback.
    try {
      if (await this.isKanbanBoard(file)) {
        const located = await this.locateKanbanCard(task, file);
        if (located) return;
      }
    } catch (err) {
      console.warn('Smart Gantt: Kanban card location failed; falling back to Markdown source.', err);
    }

    await this.openMarkdownSource(task, file);
  }

  findOpenMarkdownLeaf(file) {
    try {
      const leaves = this.app.workspace.getLeavesOfType('markdown') || [];
      if (!leaves.length) return null;

      const exact = leaves.filter(leaf => leaf?.view?.file?.path === file.path);
      if (!exact.length) return null;

      // Prefer a currently visible copy when the same note is open more than
      // once. Hidden tabs generally report a zero-sized view container.
      const visible = exact.find(leaf => {
        try {
          const el = leaf?.view?.containerEl;
          if (!el || typeof el.getBoundingClientRect !== 'function') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 20 && rect.height > 20;
        } catch (_) {
          return false;
        }
      });
      return visible || exact[0];
    } catch (_) {
      return null;
    }
  }

  async revealMarkdownTaskInLeaf(task, leaf) {
    if (!leaf) return;
    try { await this.app.workspace.revealLeaf(leaf); } catch (_) {}
    const view = leaf.view;
    if (view instanceof MarkdownView && view.editor) {
      const line = Math.max(0, Number(task.lineNo) || 0);
      view.editor.setCursor({ line, ch: 0 });
      view.editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 1 } }, true);
    }
  }

  async openMarkdownSource(task, file) {
    // Reuse an already-open source note first. This preserves the original
    // Smart Gantt behaviour: locating a task should bring the existing note
    // forward and reveal the task, not create a duplicate tab merely because
    // Gantt-originated navigation otherwise prefers fresh tabs.
    let leaf = this.findOpenMarkdownLeaf(file);
    if (leaf) {
      await this.revealMarkdownTaskInLeaf(task, leaf);
      return;
    }

    // Only create a new tab when the exact source note is not open anywhere.
    // prepareContentPane() keeps the v27 routing rule: prefer the pane above
    // the Gantt, otherwise open beside it, and never replace the Gantt leaf.
    leaf = this.prepareContentPane();
    if (!leaf) return;
    await leaf.openFile(file, { active: true });
    await this.revealMarkdownTaskInLeaf(task, leaf);
  }

  async isKanbanBoard(file) {
    try {
      const cache = this.app.metadataCache.getFileCache?.(file) || this.app.metadataCache.getCache?.(file.path);
      if (cache?.frontmatter && Object.prototype.hasOwnProperty.call(cache.frontmatter, 'kanban-plugin')) return true;
    } catch (_) {}

    // Metadata cache can briefly lag behind a just-created/renamed board.
    // Fall back to inspecting only the YAML frontmatter, never the task body.
    try {
      const text = await this.app.vault.cachedRead(file);
      const fm = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(text);
      return !!(fm && /^\s*kanban-plugin\s*:/mi.test(fm[1]));
    } catch (_) {
      return false;
    }
  }

  findOpenKanbanLeaf(file) {
    try {
      return (this.app.workspace.getLeavesOfType('kanban') || []).find(leaf => leaf?.view?.file?.path === file.path) || null;
    } catch (_) {
      return null;
    }
  }

  async getTaskSearchText(task) {
    const source = flattenHeadings(task.display || stripDisplayDateTokens(task.content || '') || '');

    // Use Obsidian's renderer itself to turn inline Markdown/wiki links into
    // the same human-readable title the user sees in the Gantt. This avoids
    // searching for literal **, [[...]], link destinations, etc.
    try {
      const scratch = document.createElement('div');
      await MarkdownRenderer.render(this.app, source, scratch, task.file.path, this.renderComponent);
      const rendered = (scratch.textContent || '').replace(/\s+/g, ' ').trim();
      if (rendered) return rendered;
    } catch (_) {}

    // Small no-DOM fallback for unusual renderer failures.
    return source
      .replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target)
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[*_~=`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async locateKanbanCard(task, file) {
    const query = await this.getTaskSearchText(task);
    if (!query) return false;

    let leaf = this.findOpenKanbanLeaf(file);
    let createdLeaf = false;

    if (!leaf) {
      // Always open a previously closed board in a fresh main-workspace tab,
      // rather than replacing the Gantt view the user is navigating from.
      leaf = this.prepareContentPane();
      if (!leaf) return false;
      createdLeaf = true;

      try {
        // Opening normally first lets the installed Kanban plugin perform its
        // own Markdown -> Kanban view interception, which also works for most
        // Kanban forks that retain the standard view type.
        await leaf.openFile(file);

        // If that interception did not occur, request the canonical Kanban
        // view type directly. TextFileView state uses the file path here.
        if (leaf?.view?.getViewType?.() !== 'kanban') {
          await leaf.setViewState({ type: 'kanban', state: { file: file.path }, active: true });
        }
      } catch (err) {
        try { leaf.detach(); } catch (_) {}
        console.warn('Smart Gantt: could not open Kanban board view.', err);
        return false;
      }
    }

    if (leaf?.view?.getViewType?.() !== 'kanban' || leaf?.view?.file?.path !== file.path) {
      if (createdLeaf) { try { leaf.detach(); } catch (_) {} }
      return false;
    }

    try { await this.app.workspace.revealLeaf(leaf); } catch (_) {}

    const searched = await this.emitKanbanSearch(leaf, query);
    if (!searched && createdLeaf) {
      // Avoid leaving behind an accidental extra board tab if integration
      // failed completely; openSource() will perform the old Markdown fallback.
      try { leaf.detach(); } catch (_) {}
    }
    return searched;
  }

  async emitKanbanSearch(leaf, query) {
    // A newly-created Kanban view mounts its component asynchronously. The
    // view-level emitter exists first, then the component attaches the search
    // hotkey listener. Retry briefly so opening + locating feels atomic.
    const waits = [0, 50, 100, 180, 300, 450];
    let emitted = false;
    let hadReadyListener = false;
    let countWasAvailable = false;

    for (let i = 0; i < waits.length; i++) {
      if (waits[i]) await new Promise(resolve => setTimeout(resolve, waits[i]));

      const view = leaf?.view;
      if (view?.getViewType?.() !== 'kanban') continue;
      const emitter = view.emitter;
      if (!emitter || typeof emitter.emit !== 'function') continue;

      let listenerCount = null;
      if (typeof emitter.listenerCount === 'function') {
        countWasAvailable = true;
        try { listenerCount = emitter.listenerCount('hotkey'); } catch (_) {}
      }

      // Standard Obsidian Kanban has one view-level hotkey listener before
      // the board component mounts and a second one once search is ready.
      // Wait for that second listener when possible, but make a final attempt
      // anyway for forks whose emitter layout differs.
      const ready = listenerCount == null || listenerCount >= 2 || i === waits.length - 1;
      if (!ready) continue;
      if (listenerCount != null && listenerCount >= 2) hadReadyListener = true;

      try {
        emitter.emit('hotkey', { commandId: 'editor:open-search', data: query });
        emitted = true;
      } catch (_) {
        continue;
      }

      await new Promise(resolve => setTimeout(resolve, 35));
      const input = view.containerEl?.querySelector?.('.kanban-plugin__filter-input');
      if (input && String(input.value || '') === query) {
        try { input.focus(); } catch (_) {}
        return true;
      }

      // If the canonical search listener was definitely mounted, the event is
      // the authoritative Kanban API even if a fork renamed the input class.
      if (hadReadyListener) return true;
    }

    // EventEmitter implementations without listenerCount are also supported;
    // in that case a successful emit is the best non-DOM confirmation.
    return emitted && !countWasAvailable;
  }

  async openTagSearch(rawTag) {
    const tag = String(rawTag || '').trim().replace(/^tag:/i, '').replace(/^#+/, '');
    if (!tag) return false;
    const query = `tag:#${tag}`;

    // Obsidian does not expose a stable public API for setting the core Search
    // query. Open the native Search view through its command, then prefer a
    // view method when available and fall back to its own input element.
    try {
      if (this.app.commands?.executeCommandById) {
        this.app.commands.executeCommandById('global-search:open');
      }

      const waits = [0, 30, 80, 150, 260];
      for (const wait of waits) {
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
        const leaves = this.app.workspace.getLeavesOfType?.('search') || [];
        const leaf = leaves[0];
        if (!leaf) continue;
        try { await this.app.workspace.revealLeaf(leaf); } catch (_) {}

        const view = leaf.view;
        if (view && typeof view.setQuery === 'function') {
          try {
            view.setQuery(query);
            return true;
          } catch (_) {}
        }

        const input = view?.containerEl?.querySelector?.('.search-input-container input, input[type="search"], input.search-input');
        if (input) {
          input.value = query;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
          try { input.focus(); } catch (_) {}
          return true;
        }
      }
    } catch (err) {
      console.warn('Smart Gantt: could not open tag search.', err);
    }
    return false;
  }

  async activateRenderedLink(event, anchor, task) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const href = String(anchor.getAttribute('href') || '').trim();

    if (anchor.classList.contains('tag')) {
      const tag = (anchor.textContent || href).trim();
      await this.openTagSearch(tag);
      return;
    }

    if (anchor.classList.contains('internal-link')) {
      const target = String(anchor.dataset?.href || anchor.getAttribute('data-href') || href || anchor.textContent || '').trim();
      if (!target) return;
      try {
        // Preserve the Gantt and route note links into a fresh tab in the
        // pane above the timeline (same-pane new tab only when no pane is above).
        await this.openInternalLinkAbove(target, task.file.path);
      } catch (err) {
        console.warn('Smart Gantt: could not open internal link.', err);
      }
      return;
    }

    if (href) {
      try {
        // MarkdownRenderer outputs real hrefs for external links. Explicitly
        // open them because this custom ItemView does not inherit Reading
        // View's delegated link handlers.
        window.open(href, '_blank', 'noopener,noreferrer');
      } catch (err) {
        console.warn('Smart Gantt: could not open external link.', err);
      }
    }
  }

  async renderMarkdownLabel(task, container) {
    container.empty();
    container.addClass('sgc-inline-markdown');
    const source = flattenHeadings(task.display || 'Untitled task');
    try {
      await MarkdownRenderer.render(this.app, source, container, task.file.path, this.renderComponent);
    } catch (_) {
      container.textContent = source;
    }
    container.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => {
      const span = document.createElement('span');
      span.className = h.className;
      while (h.firstChild) span.appendChild(h.firstChild);
      h.replaceWith(span);
    });
    container.querySelectorAll('p').forEach(p => p.classList.add('sgc-inline-p'));
    container.querySelectorAll('a').forEach(a => {
      a.setAttr('draggable', 'false');
      // Keep bar dragging from swallowing the interaction, then provide the
      // navigation/search behavior Reading View normally supplies.
      a.addEventListener('pointerdown', e => e.stopPropagation());
      a.addEventListener('click', e => void this.activateRenderedLink(e, a, task));
      a.addEventListener('dblclick', e => e.stopPropagation());
    });
  }
}

class SmartGanttSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'Smart Gantt Custom' });
    containerEl.createEl('p', { text: 'Each saved .gantt file stores one timeline’s view configuration. Task data remains live in your Markdown/Kanban notes.' });

    new Setting(containerEl)
      .setName('Default scope for new views')
      .setDesc('Each .gantt timeline stores its own scope. This only sets the default for newly created timeline files.')
      .addDropdown(dd => dd
        .addOption('current', 'Current note')
        .addOption('folder', 'Folder')
        .addOption('all', 'All markdown files')
        .setValue(this.plugin.settings.scope)
        .onChange(async value => { this.plugin.settings.scope = value; await this.plugin.saveSettings(false); }));

    new Setting(containerEl)
      .setName('Default folder path')
      .setDesc('Used when a new timeline file starts in Folder scope. Subfolders are included.')
      .addSearch(search => {
        search
          .setPlaceholder('Projects/Research')
          .setValue(this.plugin.settings.folderPath || '')
          .onChange(async value => { this.plugin.settings.folderPath = normalizeFolderPath(value); await this.plugin.saveSettings(false); });
        new FolderPathSuggest(this.app, search.inputEl);
      });

    new Setting(containerEl)
      .setName('Default lane grouping for new views')
      .setDesc('Choose the default lane grouping for newly created timelines. Heading grouping works with normal Markdown and Kanban structure; Priority uses #P1, #P2 and #P3 tags. Each .gantt file stores its own choice.')
      .addDropdown(dd => dd
        .addOption('source', 'Source Note')
        .addOption('heading2', 'Lv 2 Heading / Kanban Column')
        .addOption('heading3', 'Lv 3 Heading / Kanban Lane')
        .addOption('priority', 'Priority')
        .addOption('none', 'None')
        .setValue(this.plugin.settings.groupBy || 'source')
        .onChange(async value => { this.plugin.settings.groupBy = value; await this.plugin.saveSettings(false); }));

    new Setting(containerEl)
      .setName('Default bar colors for new timelines')
      .setDesc('Each .gantt file stores its own choice. Tag-driven modes sample the rendered CSS color from Obsidian, so themes, snippets and tag-color plugins can drive bar colors without a separate palette. Priority Tag uses #P1/#P2/#P3; First Non-Priority Tag skips those and uses the first remaining tag in task order.')
      .addDropdown(dd => dd
        .addOption('status', 'Status')
        .addOption('priority', 'Priority Tag')
        .addOption('nonpriority', 'First Non-Priority Tag')
        .setValue(this.plugin.settings.barColorMode || 'status')
        .onChange(async value => { this.plugin.settings.barColorMode = value; await this.plugin.saveSettings(false); }));

    new Setting(containerEl)
      .setName('Default zoom for new timelines')
      .setDesc('Zoom is stored per .gantt file after creation.')
      .addDropdown(dd => dd
        .addOption('day', 'Day')
        .addOption('week', 'Week')
        .addOption('month', 'Month')
        .addOption('quarter', 'Quarter')
        .setValue(this.plugin.settings.zoom || 'day')
        .onChange(async value => { this.plugin.settings.zoom = value; await this.plugin.saveSettings(false); }));

    new Setting(containerEl)
      .setName('Show unchecked tasks')
      .addToggle(t => t.setValue(this.plugin.settings.showOpen).onChange(async value => { this.plugin.settings.showOpen = value; await this.plugin.saveSettings(true); }));

    new Setting(containerEl)
      .setName('Default show checked tasks for new views')
      .setDesc('Each .gantt file stores its own choice. This only sets the default for newly created timelines.')
      .addToggle(t => t.setValue(this.plugin.settings.showDone).onChange(async value => { this.plugin.settings.showDone = value; await this.plugin.saveSettings(false); }));

    new Setting(containerEl)
      .setName('Default left task list for new views')
      .setDesc('Each .gantt file stores whether its sticky task-name column is shown. This only sets the default for newly created timelines.')
      .addToggle(t => t.setValue(this.plugin.settings.showNames).onChange(async value => { this.plugin.settings.showNames = value; await this.plugin.saveSettings(false); }));

    new Setting(containerEl)
      .setName('Short-task label preview width')
      .setDesc('Bars shorter than this width show a preview beside the bar. At this width or longer, the label moves onto the bar and truncates there if necessary.')
      .addSlider(slider => slider
        .setLimits(80, 500, 10)
        .setDynamicTooltip()
        .setValue(Number(this.plugin.settings.shortBarLabelWidth) || 220)
        .onChange(async value => { this.plugin.settings.shortBarLabelWidth = value; await this.plugin.saveSettings(true); }));

    new Setting(containerEl)
      .setName('Show checked/unchecked task panel below timeline')
      .setDesc('Off by default. This is the legacy-style panel you wanted removed from the normal view.')
      .addToggle(t => t.setValue(this.plugin.settings.showTaskList).onChange(async value => { this.plugin.settings.showTaskList = value; await this.plugin.saveSettings(true); }));
  }
}

class SmartGanttCustomPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) || {});
    this.lastMarkdownFilePath = '';
    this.suppressCurrentTracking = false;
    this.ganttOpenBypassLeaves = new WeakSet();
    this.kanbanLiveHooks = new Map();
    this.captureCurrentMarkdown();
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.captureCurrentMarkdown()));
    this.registerEvent(this.app.workspace.on('file-open', file => {
      const active = this.app.workspace.getActiveFile();
      if (file && file.extension === 'md' && active && active.path === file.path) this.captureCurrentMarkdown(file);
      this.scanKanbanLiveHooks();
    }));
    this.registerEvent(this.app.workspace.on('layout-change', () => this.scanKanbanLiveHooks()));
    this.registerView(VIEW_TYPE, leaf => new SmartGanttView(leaf, this));
    this.registerExtensions([GANTT_EXTENSION], VIEW_TYPE);
    this.installGanttNewTabGuard();
    this.addRibbonIcon('calendar-range', 'New Smart Gantt timeline', () => void this.createTimeline());
    this.addCommand({ id: 'open-smart-gantt', name: 'New Smart Gantt timeline', callback: () => void this.createTimeline() });
    this.addCommand({ id: 'refresh-smart-gantt', name: 'Refresh Smart Gantt timeline', callback: () => void this.refreshViews() });
    this.addSettingTab(new SmartGanttSettingTab(this.app, this));
  }

  async onunload() {
    this.uninstallKanbanLiveHooks();
    this.uninstallGanttNewTabGuard();
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  buildKanbanDateSignature(text, file) {
    // Deliberately track only Gantt-relevant date/check state here. Card title
    // typing, cursor movement, etc. should keep using the normal debounced vault
    // refresh path and must not cause a full timeline render on every keystroke.
    const parts = [];
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const task = parseCheckboxLine(lines[i], i, file, null);
      if (!task || !task.start || !task.end) continue;
      parts.push(`${i}:${task.checked ? 1 : 0}:${isoDate(task.start)}:${isoDate(task.end)}`);
    }
    return parts.join('|');
  }

  acknowledgeKanbanLiveState(file, text) {
    if (!(file instanceof TFile) || !this.kanbanLiveHooks) return;
    const signature = this.buildKanbanDateSignature(text, file);
    for (const record of this.kanbanLiveHooks.values()) {
      const recordFile = record?.view?.file || record?.file;
      if (recordFile?.path === file.path) record.dateSignature = signature;
    }
  }

  queueKanbanLiveSignal(record) {
    if (!record || record.queued) return;
    record.queued = true;
    queueMicrotask(() => {
      record.queued = false;
      const view = record.view;
      const file = view?.file || record.file;
      if (!view || !file || typeof view.getViewData !== 'function') return;
      let text;
      try { text = String(view.getViewData() ?? ''); } catch (_) { return; }
      const nextSignature = this.buildKanbanDateSignature(text, file);
      if (nextSignature === record.dateSignature) return;
      record.dateSignature = nextSignature;

      // This is the actual fast path: use Kanban's already-updated in-memory
      // Markdown immediately. Do not wait for TextFileView.requestSave(), Relay,
      // or Vault.modify() to finish. Only Gantts that include this file rerender.
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
        const gantt = leaf?.view;
        if (gantt instanceof SmartGanttView && gantt.fileAffectsCurrentView(file)) {
          void gantt.refreshFromLiveKanban(file, text);
        }
      }
    });
  }

  scanKanbanLiveHooks() {
    let leaves = [];
    try { leaves = this.app.workspace.getLeavesOfType('kanban') || []; } catch (_) { return; }
    for (const leaf of leaves) {
      const view = leaf?.view;
      const file = view?.file;
      if (!(file instanceof TFile) || file.extension !== 'md') continue;

      let stateManager = null;
      try {
        stateManager = view.plugin?.getStateManager?.(file) || view.plugin?.stateManagers?.get?.(file) || null;
      } catch (_) {}
      if (!stateManager || typeof stateManager.setState !== 'function') continue;

      let record = this.kanbanLiveHooks.get(stateManager);
      if (record) {
        record.view = view;
        record.file = file;
        continue;
      }

      const originalSetState = stateManager.setState;
      record = {
        stateManager,
        view,
        file,
        originalSetState,
        wrappedSetState: null,
        originalSetViewData: null,
        wrappedSetViewData: null,
        dateSignature: '',
        queued: false,
      };
      try {
        record.dateSignature = this.buildKanbanDateSignature(String(view.getViewData?.() ?? ''), file);
      } catch (_) {}

      const plugin = this;
      record.wrappedSetState = function(...args) {
        const result = originalSetState.apply(this, args);
        plugin.queueKanbanLiveSignal(record);
        return result;
      };
      try { stateManager.setState = record.wrappedSetState; } catch (_) { continue; }

      // Relay's TextFileView bridge may apply an incoming collaborative update
      // via setViewData rather than through a card UI action. Hook that boundary
      // as well; the date signature deduplicates it when setState also fires.
      if (typeof view.setViewData === 'function') {
        const originalSetViewData = view.setViewData;
        record.originalSetViewData = originalSetViewData;
        record.wrappedSetViewData = function(...args) {
          const result = originalSetViewData.apply(this, args);
          plugin.queueKanbanLiveSignal(record);
          return result;
        };
        try { view.setViewData = record.wrappedSetViewData; } catch (_) {
          record.originalSetViewData = null;
          record.wrappedSetViewData = null;
        }
      }

      this.kanbanLiveHooks.set(stateManager, record);
    }
  }

  uninstallKanbanLiveHooks() {
    if (!this.kanbanLiveHooks) return;
    for (const record of this.kanbanLiveHooks.values()) {
      try {
        if (record.stateManager?.setState === record.wrappedSetState) {
          record.stateManager.setState = record.originalSetState;
        }
      } catch (_) {}
      try {
        if (record.view?.setViewData === record.wrappedSetViewData && record.originalSetViewData) {
          record.view.setViewData = record.originalSetViewData;
        }
      } catch (_) {}
    }
    this.kanbanLiveHooks.clear();
  }

  captureCurrentMarkdown(fileOverride = null) {
    if (this.suppressCurrentTracking) return this.lastMarkdownFilePath || '';
    const file = fileOverride instanceof TFile ? fileOverride : this.app.workspace.getActiveFile();
    if (file && file.extension === 'md') {
      const changed = file.path !== this.lastMarkdownFilePath;
      this.lastMarkdownFilePath = file.path;
      if (changed) {
        for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
          const view = leaf?.view;
          if (view instanceof SmartGanttView) view.adoptCurrentMarkdown(file.path);
        }
      }
    }
    return this.lastMarkdownFilePath || '';
  }

  installGanttNewTabGuard() {
    const proto = WorkspaceLeaf?.prototype;
    if (!proto || typeof proto.openFile !== 'function' || this.originalLeafOpenFile) return;
    const plugin = this;
    const original = proto.openFile;
    this.originalLeafOpenFile = original;
    this.guardedLeafOpenFile = async function(file, openState) {
      if (file?.extension === GANTT_EXTENSION && !plugin.ganttOpenBypassLeaves.has(this)) {
        return plugin.openGanttFileInNewTab(file, this, openState);
      }
      return original.call(this, file, openState);
    };
    proto.openFile = this.guardedLeafOpenFile;
  }

  uninstallGanttNewTabGuard() {
    const proto = WorkspaceLeaf?.prototype;
    if (proto && this.originalLeafOpenFile && proto.openFile === this.guardedLeafOpenFile) {
      proto.openFile = this.originalLeafOpenFile;
    }
    this.originalLeafOpenFile = null;
    this.guardedLeafOpenFile = null;
  }

  async openGanttFileInNewTab(file, preferredLeaf = null, openState = {}) {
    const workspace = this.app.workspace;
    this.suppressCurrentTracking = true;
    try {
      if (preferredLeaf) workspace.setActiveLeaf(preferredLeaf, { focus: false });
    } finally {
      this.suppressCurrentTracking = false;
    }
    const leaf = workspace.getLeaf('tab');
    if (!leaf) return;
    const openFile = this.originalLeafOpenFile || WorkspaceLeaf?.prototype?.openFile;
    if (typeof openFile !== 'function') return;
    this.ganttOpenBypassLeaves.add(leaf);
    try {
      await openFile.call(leaf, file, Object.assign({}, openState, { active: true }));
    } finally {
      this.ganttOpenBypassLeaves.delete(leaf);
    }
    try { await workspace.revealLeaf(leaf); } catch (_) {}
    return leaf;
  }

  getCurrentMarkdownPath() {
    this.captureCurrentMarkdown();
    return this.lastMarkdownFilePath || '';
  }

  timelineBaseName(config, currentFile) {
    if (config.scope === 'current' && currentFile) return `Gantt — ${currentFile.basename}`;
    if (config.scope === 'folder' && config.folderPath) {
      const label = config.folderPath.split('/').filter(Boolean).pop();
      if (label) return `Gantt — ${label}`;
    }
    if (config.scope === 'all') return 'Gantt — All files';
    return 'Gantt timeline';
  }

  uniqueTimelinePath(directory, baseName) {
    const dir = normalizeFolderPath(directory);
    const safeBase = String(baseName || 'Gantt timeline').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || 'Gantt timeline';
    let n = 1;
    while (true) {
      const suffix = n === 1 ? '' : ` ${n}`;
      const filename = `${safeBase}${suffix}.${GANTT_EXTENSION}`;
      const path = dir ? `${dir}/${filename}` : filename;
      if (!this.app.vault.getAbstractFileByPath(path)) return path;
      n++;
    }
  }

  async createTimeline() {
    const currentPath = this.getCurrentMarkdownPath();
    const currentFile = currentPath ? this.app.vault.getAbstractFileByPath(currentPath) : null;
    const config = defaultTimelineConfig(this, currentPath);
    const directory = currentFile instanceof TFile && currentFile.parent && !currentFile.parent.isRoot() ? currentFile.parent.path : '';
    const path = this.uniqueTimelinePath(directory, this.timelineBaseName(config, currentFile instanceof TFile ? currentFile : null));
    let file;
    try {
      file = await this.app.vault.create(path, serializeTimelineConfig(config));
    } catch (error) {
      new Notice(`Could not create timeline file: ${error?.message || error}`);
      return;
    }
    await this.openGanttFileInNewTab(file, this.app.workspace.activeLeaf || null, { active: true });
  }

  async saveSettings(refresh = false) {
    await this.saveData(this.settings);
    if (refresh) await this.refreshViews();
  }

  async refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view && typeof leaf.view.refresh === 'function') await leaf.view.refresh();
    }
  }
}

module.exports = SmartGanttCustomPlugin;
