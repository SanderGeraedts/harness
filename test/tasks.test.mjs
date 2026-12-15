import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { parse } from '../lib/frontmatter.mjs';
import { HARNESS_ROOT } from '../lib/paths.mjs';
import { run } from '../lib/task.mjs';
import { appendLog, checkTasks, describe as describeTask, logEntries, nextId, readStore } from '../lib/tasks.mjs';
import { convert, migrate } from '../lib/tasks-to-dex.mjs';
import { cleanUp, dexTask, task, tempDir, write, writeDex } from './helpers.mjs';

after(cleanUp);

describe('front matter', () => {
  it('reads strings, bare words, comments and lists', () => {
    const { fields } = parse('---\nid: T-0001\ntitle: "A: title, with # and \\"quotes\\""  # note\nstatus: Open   # Open | Done\ndone_on: ""\nlist: [G-0001, D-0002]\nempty: []\n---\nbody');
    assert.equal(fields.id, 'T-0001');
    assert.equal(fields.title, 'A: title, with # and "quotes"');
    assert.equal(fields.status, 'Open');
    assert.equal(fields.done_on, '');
    assert.deepEqual(fields.list, ['G-0001', 'D-0002']);
    assert.deepEqual(fields.empty, []);
  });
});

describe('tasks in dex (G-0034)', () => {
  it('reads status from dex: Open, Doing, Done, and Dropped by its result', () => {
    const dir = tempDir();
    writeDex(dir, [
      dexTask({ id: 'T-0001' }),
      dexTask({ id: 'T-0002', status: 'Doing', log: '- 2026-01-03 developer: started\n' }),
      dexTask({ id: 'T-0003', status: 'Done', log: '- 2026-01-04 tester: passed\n' }),
      dexTask({ id: 'T-0004', status: 'Dropped', log: '- 2026-01-04 architect: dropped\n' }),
    ]);
    const { tasks, problems } = checkTasks(dir);
    assert.deepEqual(problems, []);
    assert.deepEqual(tasks.map((t) => t.status), ['Open', 'Doing', 'Done', 'Dropped']);
    assert.equal(tasks[2].doneOn, '2026-01-04');
    assert.equal(tasks[0].summary, 'One sentence about do the thing.');
  });

  it('reports what makes a task unusable', () => {
    const dir = tempDir();
    writeDex(dir, [
      dexTask({ id: 'T-0001', check: false }),
      dexTask({ id: 'T-0002', status: 'Doing' }),
      dexTask({ id: 'T-0003', status: 'Done' }),
      dexTask({ id: 'T-0004', size: 'medium' }),
      dexTask({ id: 'T-0005', blockedBy: ['T-0099'] }),
      dexTask({ id: 'T-0005', title: '' }),
    ]);
    write(dir, '.dex/tasks.jsonl', `${readFileSync(join(dir, '.dex/tasks.jsonl'), 'utf8')}not json\n`);
    assert.deepEqual(checkTasks(dir).problems, [
      ".dex/tasks.jsonl line 7 isn't a JSON object",
      '.dex/tasks.jsonl T-0001: no "# Done when" section in its description',
      '.dex/tasks.jsonl T-0002: Doing but the Log is empty',
      '.dex/tasks.jsonl T-0003: Done but the Log is empty',
      '.dex/tasks.jsonl T-0004: size "medium" isn\'t small/full',
      '.dex/tasks.jsonl T-0005: the id is used twice',
      '.dex/tasks.jsonl T-0005: no name',
      ".dex/tasks.jsonl T-0005: blocked by T-0099, which isn't a task",
    ]);
  });

  it('a subtask needs no check or Log of its own, but a parent that exists', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask({ id: 'T-0001' }), dexTask({ id: 'abc12345', parent: 'T-0001', status: 'Done', check: false }), dexTask({ id: 'def67890', parent: 'gone', check: false })]);
    assert.deepEqual(checkTasks(dir).problems, [".dex/tasks.jsonl def67890: its parent gone isn't a task"]);
  });

  it('reads a size: small or full, and full when it has none (G-0031)', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask({ id: 'T-0001', size: 'small' }), dexTask({ id: 'T-0002', size: 'full' }), dexTask({ id: 'T-0003' })]);
    assert.deepEqual(checkTasks(dir).tasks.map((t) => t.size), ['small', 'full', 'full']);
  });

  it('fails while there is no store, or task files are left in docs/tasks', () => {
    const dir = tempDir();
    assert.deepEqual(checkTasks(dir).problems, [".dex/tasks.jsonl doesn't exist: run harness tasks-to-dex"]);
    write(dir, 'docs/tasks/T-0001-a.md', task());
    assert.deepEqual(checkTasks(dir).problems, ['docs/tasks still holds 1 task file: run harness tasks-to-dex']);
  });

  it('joins a Log entry with its continuation lines', () => {
    assert.deepEqual(logEntries('# Log\n\nOne line each.\n- 2026-01-03 developer: built it.\n  Remaining: a look on a phone.\n- next\n'), [
      '2026-01-03 developer: built it. Remaining: a look on a phone.',
      'next',
    ]);
  });

  it('adds a Log line after the last entry, before any later section, and adds the section when missing', () => {
    assert.equal(appendLog('# Goal\n\nX\n\n# Log\n\nOne line each.\n- a\n', 'b'), '# Goal\n\nX\n\n# Log\n\nOne line each.\n- a\n- b\n');
    assert.equal(appendLog('# Log\n\n- a\n\n# After\n\nY\n', 'b'), '# Log\n\n- a\n- b\n\n# After\n\nY\n');
    assert.equal(appendLog('# Goal\n\nX', 'b'), '# Goal\n\nX\n\n# Log\n\n- b\n');
    assert.equal(appendLog('# Log\n', 'b'), '# Log\n\n- b\n');
  });

  it('numbers new tasks after the highest T-NNNN, ignoring dex ids', () => {
    assert.equal(nextId([]), 'T-0001');
    assert.equal(nextId([{ id: 'T-0002' }, { id: 'zz99yy88' }, { id: 'T-0010' }]), 'T-0011');
  });

  it('the task template has a size, full by default, and a Done when section', () => {
    const text = readFileSync(join(HARNESS_ROOT, 'templates/task.md'), 'utf8');
    assert.equal(parse(text).fields.size, 'full');
    assert.equal(describeTask({ id: 'x', name: 'x', description: text }).hasCheck, true);
  });

  it("the harness's own tasks are valid", () => {
    assert.deepEqual(checkTasks(HARNESS_ROOT).problems, []);
  });
});

describe('harness task', () => {
  const now = new Date(2026, 0, 5, 12);

  it('new: the next T-NNNN, from the template or a file, with blockers and their inverse', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask({ id: 'T-0001' })]);
    write(dir, '.harness/task-template.md', '---\nsize: full\n---\n\n# Done when\n\nX\n');
    write(dir, 'scratch/t.md', '---\nsize: small\n---\n\n# Goal\n\nLine one\nline "two"\n\n# Done when\n\nY\n');
    assert.equal(run(['new', 'Second', 'task', '--blocked-by', 'T-0001'], dir, now).out, 'T-0002');
    assert.equal(run(['new', 'Third', '--from', 'scratch/t.md'], dir, now).out, 'T-0003');
    const raw = readStore(dir).raw;
    assert.deepEqual(raw.map((t) => t.id), ['T-0001', 'T-0002', 'T-0003']);
    assert.equal(raw[1].name, 'Second task');
    assert.match(raw[1].description, /^---\nsize: full/);
    assert.deepEqual(raw[1].blockedBy, ['T-0001']);
    assert.deepEqual(raw[0].blocks, ['T-0002']);
    assert.match(raw[2].description, /line "two"/);
    assert.deepEqual(checkTasks(dir).problems, []);
    assert.throws(() => run(['new', 'X', '--blocked-by', 'T-0099'], dir, now), /no task T-0099/);
    assert.throws(() => run(['new', 'X', '--id', 'T-0001'], dir, now), /already a task T-0001/);
  });

  it('writes the store the way dex does: sorted by id, one object per line', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask({ id: 'T-0002' })]);
    run(['new', 'First', '--id', 'T-0001'], dir, now);
    const lines = readFileSync(join(dir, '.dex/tasks.jsonl'), 'utf8').split('\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[2], '');
    assert.deepEqual(lines.slice(0, 2).map((l) => JSON.parse(l).id), ['T-0001', 'T-0002']);
    assert.deepEqual(Object.keys(JSON.parse(lines[0])), Object.keys(dexTask()));
  });

  it('text, describe and log', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask({ id: 'T-0001', status: 'Doing', log: '- 2026-01-03 developer: started\n' })]);
    assert.match(run(['text', 'T-0001'], dir, now).out, /# Done when/);
    assert.equal(run(['log', 'T-0001', 'tester:', 'passed,', 'Remaining: a look'], dir, now).out, 'T-0001: - 2026-01-05 tester: passed, Remaining: a look');
    assert.deepEqual(checkTasks(dir).tasks[0].log.at(-1), '2026-01-05 tester: passed, Remaining: a look');
    write(dir, 'new.md', '# Done when\n\nZ\n\n# Log\n\n- kept\n');
    run(['describe', 'T-0001', '--from', 'new.md'], dir, now);
    assert.equal(readStore(dir).raw[0].description, '# Done when\n\nZ\n\n# Log\n\n- kept\n');
    assert.equal(readStore(dir).raw[0].updated_at, now.toISOString());
    assert.throws(() => run(['text', 'T-0009'], dir, now), /no task T-0009/);
    assert.throws(() => run(['log', 'T-0001', 'tester'], dir, now), /harness task log/);
    assert.throws(() => run(['nope'], dir, now), /harness task new/);
  });
});

describe('harness tasks-to-dex', () => {
  it('moves task files into the store, keeping id, status, Log, result and depends_on', () => {
    const dir = tempDir();
    write(dir, 'docs/tasks/T-0001-a.md', task({ id: 'T-0001', title: 'First', status: 'Done', doneOn: '2026-01-04', size: 'small', log: '- 2026-01-03 developer: built\n- 2026-01-04 tester: passed\n' }).replace('result: []', 'result: [https://github.com/o/r/pull/7]'));
    write(dir, 'docs/tasks/T-0002-b.md', task({ id: 'T-0002', title: 'Second', status: 'Doing', log: '- 2026-01-05 developer: Remaining: a look\n' }).replace('depends_on: []', 'depends_on: [T-0001]'));
    write(dir, 'docs/tasks/T-0003-c.md', task({ id: 'T-0003', title: 'Third', status: 'Dropped', log: '- 2026-01-06 architect: not needed after all\n' }));
    write(dir, 'docs/tasks/index.md', '# Tasks\n\nGenerated from the task files by `harness tasks-index`.\n');
    write(dir, 'docs/tasks/_template.md', task({ id: 'T-NNNN' }));
    const r = migrate(dir);
    assert.deepEqual(r.moved, ['T-0001', 'T-0002', 'T-0003']);
    assert.equal(existsSync(join(dir, 'docs/tasks')), false, 'the folder is gone');
    const { tasks, problems } = checkTasks(dir);
    assert.deepEqual(problems, []);
    assert.deepEqual(tasks.map((t) => [t.id, t.title, t.status, t.size]), [['T-0001', 'First', 'Done', 'small'], ['T-0002', 'Second', 'Doing', 'full'], ['T-0003', 'Third', 'Dropped', 'full']]);
    assert.equal(tasks[0].result, 'https://github.com/o/r/pull/7');
    assert.equal(tasks[0].doneOn, '2026-01-04');
    assert.deepEqual(tasks[1].blockedBy, ['T-0001']);
    assert.equal(readStore(dir).raw[0].blocks[0], 'T-0002');
    assert.equal(tasks[1].log.at(-1), '2026-01-05 developer: Remaining: a look');
    assert.equal(tasks[2].result, 'Dropped: 2026-01-06 architect: not needed after all');
    assert.equal(tasks[0].summary, 'One sentence about first.');
  });

  it('keeps the body as it was, below a front matter of summary, size and decisions', () => {
    const t = convert(task({ id: 'T-0004', title: 'X' }).replace('decisions: []', 'decisions: [G-0001, D-0002]'), 'T-0004-x.md');
    assert.equal(t.description, '---\nsummary: "One sentence about x."\nsize: full\ndecisions: [G-0001, D-0002]\n---\n\n# Goal\n\nSomething.\n\n# Done when\n\nA check passes.\n\n# Log\n\nOne line each, newest last.\n');
    assert.equal(t.created_at, '2026-01-02T00:00:00.000Z');
    assert.equal(t.started_at, null);
  });

  it('refuses an id that is taken, a dependency that is missing, and a file it cannot read', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask({ id: 'T-0001' })]);
    write(dir, 'docs/tasks/T-0001-a.md', task());
    assert.throws(() => migrate(dir), /already has a task T-0001/);
    const other = tempDir();
    write(other, 'docs/tasks/T-0002-b.md', task({ id: 'T-0002' }).replace('depends_on: []', 'depends_on: [T-0001]'));
    assert.throws(() => migrate(other), /T-0002 depends on T-0001/);
    assert.throws(() => convert(task({ id: 'T-0009' }), 'T-0005-e.md'), /doesn't match the file name/);
    assert.throws(() => convert(task({ status: 'Finished' }), 'T-0001-a.md'), /status "Finished"/);
  });

  it('moves the longest sections of a task too long for dex into a notes file, and links them', () => {
    const dir = tempDir();
    const long = (c) => `${c.repeat(70)}\n`.repeat(400);
    write(dir, 'docs/tasks/T-0001-a.md', task({ status: 'Doing', log: '- 2026-01-03 developer: started\n' }).replace('# Done when', `# Design\n\n${long('d')}\n# Test\n\n${long('t')}${long('t')}\n# Done when`));
    const r = migrate(dir);
    assert.deepEqual(r.notes, ['docs/task-notes/T-0001.md']);
    assert.deepEqual(checkTasks(dir).problems, []);
    const text = readStore(dir).raw[0].description;
    assert.match(text, /# Test\n\nToo long for dex: in `docs\/task-notes\/T-0001\.md`\./);
    assert.match(text, /# Design\n\nddd/, 'the shorter section stays once it fits');
    assert.match(text, /# Done when\n\nA check passes\./);
    const notes = readFileSync(join(dir, 'docs/task-notes/T-0001.md'), 'utf8');
    assert.match(notes, /^# T-0001: the sections too long for dex\n[\s\S]*## Test\n\nttt/);
    assert.doesNotMatch(notes, /## Design/);
  });

  it('check and harness task refuse a description longer than dex reads', () => {
    const dir = tempDir();
    writeDex(dir, [dexTask()]);
    write(dir, 'big.md', `# Done when\n\n${'x'.repeat(51200)}`);
    assert.throws(() => run(['describe', 'T-0001', '--from', 'big.md'], dir), /dex reads at most 51200/);
    assert.throws(() => run(['new', 'Big', '--from', 'big.md'], dir), /dex reads at most 51200/);
    writeDex(dir, [{ ...dexTask(), description: `# Done when\n\n${'x'.repeat(51200)}` }]);
    assert.match(checkTasks(dir).problems[0], /T-0001: its description is 51213 characters, and dex reads at most 51200/);
  });

  it("leaves an index or template that isn't the harness's", () => {
    const dir = tempDir();
    write(dir, 'docs/tasks/index.md', 'ours\n');
    migrate(dir);
    assert.equal(readFileSync(join(dir, 'docs/tasks/index.md'), 'utf8'), 'ours\n');
  });

  it('without task files it writes an empty store once; a dry run writes nothing', () => {
    const dir = tempDir();
    assert.deepEqual(migrate(dir, { dryRun: true }), { moved: [], removed: [], notes: [], created: true });
    assert.equal(existsSync(join(dir, '.dex/tasks.jsonl')), false);
    assert.equal(migrate(dir).created, true);
    assert.equal(readFileSync(join(dir, '.dex/tasks.jsonl'), 'utf8'), '');
    assert.equal(migrate(dir).created, false);
    assert.deepEqual(checkTasks(dir).problems, []);
  });
});
