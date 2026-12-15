// harness tasks-to-dex: moves the task files of docs/tasks into dex's store (G-0034), and
// removes them with the generated index and the old template. Ids, status, Log, result and
// depends_on are kept. Without task files it only makes sure the store exists.
//   harness tasks-to-dex [--dry-run]
import { existsSync, mkdirSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { list, parse, read } from './frontmatter.mjs';
import { DEX_MAX, LEGACY_TASKS_DIR, NOTES_DIR, STORE, legacyTaskFiles, linkInverses, logEntries, newTask, readStore, writeStore } from './tasks.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const iso = (date) => `${date}T00:00:00.000Z`;

// One task file as a dex task.
export function convert(text, file) {
  const { fields, body } = parse(text);
  const rest = body.replace(/^---\n[\s\S]*?\n---\n*/, '');
  const status = fields.status;
  const id = fields.id;
  if (!/^T-\d{4}$/.test(id ?? '') || !file.startsWith(`${id}-`)) throw new Error(`${file}: id ${id} doesn't match the file name`);
  if (!['Open', 'Doing', 'Done', 'Dropped'].includes(status)) throw new Error(`${file}: status "${status}" isn't Open/Doing/Done/Dropped`);

  const head = ['---'];
  if (fields.description) head.push(`summary: ${JSON.stringify(fields.description)}`);
  head.push(`size: ${fields.size || 'full'}`);
  head.push(`decisions: [${list(fields.decisions).join(', ')}]`);
  head.push('---');
  const description = `${head.join('\n')}\n\n${rest.replace(/\s*$/, '')}\n`;

  const dates = logEntries(text)
    .map((e) => e.slice(0, 10))
    .filter((d) => DATE.test(d))
    .sort();
  const raised = DATE.test(fields.raised_on ?? '') ? fields.raised_on : (dates[0] ?? '1970-01-01');
  const done = DATE.test(fields.done_on ?? '') ? fields.done_on : (dates.at(-1) ?? raised);
  const t = newTask({ id, name: fields.title || id, description, blockedBy: list(fields.depends_on), now: iso(raised) });
  t.updated_at = iso(dates.at(-1) && dates.at(-1) > raised ? dates.at(-1) : raised);
  if (status !== 'Open') t.started_at = iso(dates[0] ?? raised);
  if (status === 'Done' || status === 'Dropped') {
    t.completed = true;
    t.completed_at = iso(done);
    const prs = list(fields.result).join('\n');
    t.result = status === 'Dropped' ? `Dropped: ${logEntries(text).at(-1) ?? 'see the Log'}` : prs || 'Done: see the Log';
  }
  return t;
}

// A description dex can read: while it is too long, its longest section other than Goal,
// Done when and Log moves to a notes file, and a link takes its place.
export function fit(id, description, limit = DEX_MAX) {
  if (description.length <= limit) return { description, notes: '' };
  const [head, ...sections] = description.split(/^(?=# )/m);
  const keep = /^# (Goal|Done when|Log)\s*$/;
  const moved = [];
  const link = (title) => `${title}\n\nToo long for dex: in \`${NOTES_DIR}/${id}.md\`.\n\n`;
  const text = () => head + sections.join('');
  while (text().length > limit) {
    let at = -1;
    sections.forEach((s, i) => {
      const title = s.split('\n')[0];
      if (!keep.test(title) && !moved.some((m) => m.i === i) && (at < 0 || s.length > sections[at].length)) at = i;
    });
    if (at < 0) throw new Error(`${id}: its Goal, Done when and Log alone are longer than dex reads (${limit} characters)`);
    const title = sections[at].split('\n')[0];
    moved.push({ i: at, text: sections[at] });
    sections[at] = link(title);
  }
  const notes = `# ${id}: the sections too long for dex\n\nMoved here by harness tasks-to-dex (G-0034).\n\n${moved
    .sort((a, b) => a.i - b.i)
    .map((m) => m.text.replace(/^# /, '## ').replace(/\s*$/, '\n'))
    .join('\n')}`;
  return { description: text().replace(/\s*$/, '\n'), notes };
}

export function migrate(dir, { dryRun = false } = {}) {
  const files = legacyTaskFiles(dir);
  const store = readStore(dir);
  if (store.problems.length) throw new Error(store.problems.join('\n'));
  const have = new Set(store.raw.map((t) => t.id));
  const notes = [];
  const tasks = files.map((f) => {
    const t = convert(read(join(dir, LEGACY_TASKS_DIR, f)), f);
    const fitted = fit(t.id, t.description);
    t.description = fitted.description;
    if (fitted.notes) notes.push({ path: `${NOTES_DIR}/${t.id}.md`, content: fitted.notes });
    return t;
  });
  for (const t of tasks) if (have.has(t.id)) throw new Error(`${STORE} already has a task ${t.id}`);
  const all = [...store.raw, ...tasks];
  const ids = new Set(all.map((t) => t.id));
  for (const t of tasks) for (const b of t.blockedBy) if (!ids.has(b)) throw new Error(`${t.id} depends on ${b}, which isn't a task`);
  const removed = [];
  if (!dryRun) {
    for (const n of notes) {
      if (existsSync(join(dir, n.path))) throw new Error(`${n.path} already exists`);
    }
    for (const n of notes) {
      mkdirSync(join(dir, NOTES_DIR), { recursive: true });
      writeFileSync(join(dir, n.path), n.content);
    }
    if (tasks.length || !store.exists) writeStore(dir, linkInverses(all));
    const legacy = join(dir, LEGACY_TASKS_DIR);
    // The index and the template only when the harness made them; a file of the project's own stays.
    const ours = (f) => {
      const text = read(join(legacy, f));
      return f === 'index.md' ? /harness tasks-index/.test(text) : /^id: T-NNNN\b/m.test(text);
    };
    for (const f of [...files, ...['index.md', '_template.md'].filter((f) => existsSync(join(legacy, f)) && ours(f))]) {
      if (existsSync(join(legacy, f))) {
        rmSync(join(legacy, f));
        removed.push(`${LEGACY_TASKS_DIR}/${f}`);
      }
    }
    if (existsSync(legacy) && readdirSync(legacy).length === 0) rmdirSync(legacy);
  }
  return { moved: tasks.map((t) => t.id), removed, notes: notes.map((n) => n.path), created: !store.exists };
}

export function main(args, cwd = process.cwd()) {
  try {
    const dryRun = args.includes('--dry-run');
    const r = migrate(cwd, { dryRun });
    if (r.moved.length) console.log(`${dryRun ? 'would move' : 'moved'} ${r.moved.length} task${r.moved.length === 1 ? '' : 's'} to ${STORE}: ${r.moved.join(', ')}`);
    else console.log(r.created && !dryRun ? `wrote an empty ${STORE}` : `no task files in ${LEGACY_TASKS_DIR}`);
    for (const p of r.notes) console.log(`wrote ${p}: sections too long for dex, linked from the task`);
    for (const p of r.removed) console.log(`removed ${p}`);
    return 0;
  } catch (e) {
    console.error(`✗ ${e.message}`);
    return 1;
  }
}
