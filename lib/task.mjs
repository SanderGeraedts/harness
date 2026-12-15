// harness task: the task commands whose text spans lines (G-0034). Everything else goes
// through dex: pnpm exec dex list | show | start | complete | edit.
//
//   harness task new <title> [--from <file>] [--blocked-by <id,id>] [--parent <id>] [--id <id>]
//                                 a task with the next T-NNNN id; its description is the file,
//                                 or the task template
//   harness task text <id>        print a task's description
//   harness task describe <id> --from <file>
//                                 replace a task's description with the file
//   harness task log <id> <role> <text...>
//                                 add "- YYYY-MM-DD <role>: <text>" to the task's Log
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { read } from './frontmatter.mjs';
import { HARNESS_ROOT } from './paths.mjs';
import { DEX_MAX, NOTES_DIR, TEMPLATE_FILE, appendLog, linkInverses, newTask, nextId, readStore, today, writeStore } from './tasks.mjs';

const USAGE = `harness task new <title> [--from <file>] [--blocked-by <id,id>] [--parent <id>] [--id <id>]
harness task text <id>
harness task describe <id> --from <file>
harness task log <id> <role> <text...>`;

function options(args) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--(from|blocked-by|parent|id)(?:=(.*))?$/);
    if (!m) rest.push(args[i]);
    else if (m[2] !== undefined) opts[m[1]] = m[2];
    else if (i + 1 < args.length) opts[m[1]] = args[++i];
    else throw new Error(`--${m[1]} needs a value`);
  }
  return { opts, rest };
}

// dex can't read a store with a longer description, so nothing writes one.
function fits(id, description) {
  if (description.length > DEX_MAX)
    throw new Error(`${id}'s description would be ${description.length} characters, and dex reads at most ${DEX_MAX}: move long output to ${NOTES_DIR}/${id}.md and link it`);
  return description;
}

function load(cwd) {
  const store = readStore(cwd);
  if (store.problems.length) throw new Error(store.problems.join('\n'));
  return store.raw;
}

const find = (raw, id) => {
  const t = raw.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
};

export function run(args, cwd = process.cwd(), now = new Date()) {
  const [sub, ...more] = args;
  const { opts, rest } = options(more);
  const fromFile = () => {
    const path = resolve(cwd, opts.from);
    if (!existsSync(path)) throw new Error(`${opts.from} doesn't exist`);
    return read(path);
  };

  if (sub === 'new') {
    const name = rest.join(' ').trim();
    if (!name) throw new Error('a task needs a title');
    const raw = load(cwd);
    const id = opts.id ?? nextId(raw);
    if (raw.some((t) => t.id === id)) throw new Error(`there is already a task ${id}`);
    const blockedBy = (opts['blocked-by'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const b of blockedBy) find(raw, b);
    if (opts.parent) find(raw, opts.parent);
    // The project's copy of the template; in the harness itself, its source.
    const template = [join(cwd, TEMPLATE_FILE), join(HARNESS_ROOT, 'templates', 'task.md')].find((p) => existsSync(p));
    const description = opts.from ? fromFile() : read(template);
    raw.push(newTask({ id, name, description: fits(id, description), parent: opts.parent ?? null, blockedBy, now: now.toISOString() }));
    writeStore(cwd, linkInverses(raw));
    return { out: id };
  }

  if (sub === 'text') {
    if (!rest[0]) throw new Error('which task?');
    return { out: find(load(cwd), rest[0]).description ?? '' };
  }

  if (sub === 'describe') {
    if (!rest[0] || !opts.from) throw new Error('harness task describe <id> --from <file>');
    const raw = load(cwd);
    const t = find(raw, rest[0]);
    t.description = fits(t.id, fromFile());
    t.updated_at = now.toISOString();
    writeStore(cwd, raw);
    return { out: `described ${t.id}` };
  }

  if (sub === 'log') {
    const [id, role, ...words] = rest;
    const text = words.join(' ').trim();
    if (!id || !role || !text) throw new Error('harness task log <id> <role> <text...>');
    const raw = load(cwd);
    const t = find(raw, id);
    const line = `${today(now)} ${role.replace(/:$/, '')}: ${text}`;
    t.description = fits(t.id, appendLog(t.description, line));
    t.updated_at = now.toISOString();
    writeStore(cwd, raw);
    return { out: `${t.id}: - ${line}` };
  }

  throw new Error(USAGE);
}

export function main(args, cwd = process.cwd()) {
  try {
    const { out } = run(args, cwd);
    process.stdout.write(out.endsWith('\n') ? out : `${out}\n`);
    return 0;
  } catch (e) {
    console.error(`✗ ${e.message}`);
    return 1;
  }
}
