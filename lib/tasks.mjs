// The task list: dex's in-repo store, .dex/tasks.jsonl (G-0034).
//
// dex (the @zeeg/dex package) keeps one JSON object per line, sorted by id. The harness reads
// that file and, for the commands whose text spans lines (harness task), writes it in the same
// form: dex's own command line can't take a multi-line argument on Windows.
//
// A task's description starts with a small front matter block (summary, size, decisions) and
// holds the sections of the task template: Goal, Done when, Notes, Design, Test, Log.
// Status follows from dex: Open (not started), Doing (dex start), Done (dex complete), and
// Dropped (completed with a result that starts with "Dropped:").
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { list, parse, read } from './frontmatter.mjs';

export const STORE = '.dex/tasks.jsonl';
export const TEMPLATE_FILE = '.harness/task-template.md';
export const LEGACY_TASKS_DIR = 'docs/tasks';
export const DEX_PACKAGE = '@zeeg/dex';
// dex refuses to read the whole store when one task's name, description or result is longer.
export const DEX_MAX = 51200;
// Where text too long for a description goes, linked from it.
export const NOTES_DIR = 'docs/task-notes';
// The range harness init adds to a project's devDependencies; the template pins the same.
export const DEX_RANGE = '^0.16.0';
export const STATUSES = ['Open', 'Doing', 'Done', 'Dropped'];
// The architect sizes each task (G-0031). A task without a size counts as full.
export const SIZES = ['small', 'full'];

const ID = /^T-(\d{4})$/;

// Log entries: a line starting with "- ", plus its indented continuation lines.
export function logEntries(text) {
  const log = String(text ?? '').replace(/\r\n/g, '\n').split(/^# Log\s*$/m)[1] ?? '';
  const entries = [];
  for (const line of log.split('\n')) {
    if (line.startsWith('- ')) entries.push(line.slice(2).trim());
    else if (/^\s+\S/.test(line) && entries.length) entries[entries.length - 1] += ` ${line.trim()}`;
  }
  return entries;
}

export function statusOf(raw) {
  if (raw.completed) return /^\s*Dropped:/i.test(raw.result ?? '') ? 'Dropped' : 'Done';
  return raw.started_at ? 'Doing' : 'Open';
}

// The harness's view of one dex task.
export function describe(raw) {
  const description = String(raw.description ?? '').replace(/\r\n/g, '\n');
  const { fields } = parse(description);
  return {
    id: raw.id,
    title: raw.name,
    summary: fields.summary ?? '',
    status: statusOf(raw),
    size: fields.size === undefined || fields.size === '' ? 'full' : fields.size,
    decisions: list(fields.decisions),
    parent: raw.parent_id ?? null,
    blockedBy: raw.blockedBy ?? [],
    doneOn: raw.completed_at ? String(raw.completed_at).slice(0, 10) : '',
    result: raw.result ?? '',
    hasCheck: /^# Done when\s*$/m.test(description),
    log: logEntries(description),
  };
}

// Reads the store: { exists, raw, problems }. A line that isn't a JSON object is a problem.
export function readStore(dir) {
  const path = join(dir, STORE);
  if (!existsSync(path)) return { exists: false, raw: [], problems: [] };
  const raw = [];
  const problems = [];
  read(path)
    .split('\n')
    .forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const t = JSON.parse(line);
        if (t === null || typeof t !== 'object' || Array.isArray(t)) throw new Error('not an object');
        raw.push(t);
      } catch {
        problems.push(`${STORE} line ${i + 1} isn't a JSON object`);
      }
    });
  return { exists: true, raw, problems };
}

// Written the way dex writes it: sorted by id, one object per line.
export function writeStore(dir, raw) {
  const path = join(dir, STORE);
  mkdirSync(dirname(path), { recursive: true });
  const sorted = [...raw].sort((a, b) => a.id.localeCompare(b.id));
  writeFileSync(path, sorted.map((t) => `${JSON.stringify(t)}\n`).join(''));
}

// Task files from before G-0034, still in docs/tasks.
export function legacyTaskFiles(dir) {
  const legacy = join(dir, LEGACY_TASKS_DIR);
  return existsSync(legacy) ? readdirSync(legacy).filter((f) => /^T-\d{4}-.*\.md$/.test(f)).sort() : [];
}

// The problems that make harness check fail, and the tasks read.
export function checkTasks(dir) {
  const problems = [];
  const legacy = legacyTaskFiles(dir);
  if (legacy.length) problems.push(`${LEGACY_TASKS_DIR} still holds ${legacy.length} task file${legacy.length === 1 ? '' : 's'}: run harness tasks-to-dex`);
  const store = readStore(dir);
  if (!store.exists) {
    if (!legacy.length) problems.push(`${STORE} doesn't exist: run harness tasks-to-dex`);
    return { tasks: [], problems };
  }
  problems.push(...store.problems);
  const ids = new Set();
  const tasks = [];
  for (const raw of store.raw) {
    if (typeof raw.id !== 'string' || !raw.id) {
      problems.push(`${STORE}: a task has no id`);
      continue;
    }
    const t = describe(raw);
    const at = `${STORE} ${t.id}`;
    if (ids.has(t.id)) problems.push(`${at}: the id is used twice`);
    ids.add(t.id);
    if (!t.title) problems.push(`${at}: no name`);
    for (const field of ['name', 'description', 'result'])
      if (String(raw[field] ?? '').length > DEX_MAX)
        problems.push(`${at}: its ${field} is ${String(raw[field]).length} characters, and dex reads at most ${DEX_MAX}: move long output to ${NOTES_DIR}/${t.id}.md and link it`);
    if (!SIZES.includes(t.size)) problems.push(`${at}: size "${t.size}" isn't ${SIZES.join('/')}`);
    // A subtask is a step of its task: the task above it carries the check and the Log.
    if (!t.parent) {
      if (!t.hasCheck) problems.push(`${at}: no "# Done when" section in its description`);
      if ((t.status === 'Done' || t.status === 'Doing') && t.log.length === 0) problems.push(`${at}: ${t.status} but the Log is empty`);
    }
    tasks.push(t);
  }
  for (const t of tasks) {
    for (const b of t.blockedBy) if (!ids.has(b)) problems.push(`${STORE} ${t.id}: blocked by ${b}, which isn't a task`);
    if (t.parent && !ids.has(t.parent)) problems.push(`${STORE} ${t.id}: its parent ${t.parent} isn't a task`);
  }
  return { tasks, problems };
}

// The next T-NNNN id.
export function nextId(raw) {
  const max = raw.reduce((m, t) => Math.max(m, Number(ID.exec(t.id ?? '')?.[1] ?? 0)), 0);
  return `T-${String(max + 1).padStart(4, '0')}`;
}

export const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// A task in dex's shape, with dex's key order.
export function newTask({ id, name, description = '', parent = null, blockedBy = [], now = new Date().toISOString() }) {
  return {
    id,
    parent_id: parent,
    name,
    description,
    priority: 1,
    completed: false,
    result: null,
    metadata: null,
    created_at: now,
    updated_at: now,
    started_at: null,
    completed_at: null,
    blockedBy: [...blockedBy],
    blocks: [],
    children: [],
  };
}

// Keeps dex's inverse lists (blocks, children) in step with blockedBy and parent_id.
export function linkInverses(raw) {
  const byId = new Map(raw.map((t) => [t.id, t]));
  for (const t of raw) {
    t.blocks = [];
    t.children = [];
  }
  for (const t of raw) {
    for (const b of t.blockedBy ?? []) byId.get(b)?.blocks.push(t.id);
    if (t.parent_id) byId.get(t.parent_id)?.children.push(t.id);
  }
  return raw;
}

// Adds one Log line, after the last entry of the Log section (which is added when missing).
export function appendLog(description, line) {
  const text = String(description ?? '').replace(/\r\n/g, '\n').replace(/\s*$/, '');
  const entry = `- ${line}`;
  if (!/^# Log[ \t]*$/m.test(text)) return `${text}\n\n# Log\n\n${entry}\n`;
  const [before, after] = text.split(/^# Log[ \t]*$/m);
  const next = after.search(/^# /m);
  const log = (next < 0 ? after : after.slice(0, next)).replace(/\s*$/, '');
  const rest = next < 0 ? '' : `\n\n${after.slice(next)}`;
  const body = log.trim() ? `${log}\n${entry}` : `\n\n${entry}`;
  return `${before}# Log${body}${rest}\n`;
}
