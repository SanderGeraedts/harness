---
id: G-0034
title: "Tasks live in dex: one dex task per task in the committed .dex/tasks.jsonl, with a check; their status moves in the same pull request as the work"
description: "The task list is the in-repo store of dex (@zeeg/dex, a pinned devDependency): one task per dex task, its description from the task template with a Done-when check, status from dex (Open, Doing, Done, Dropped), blockers for what must be Done first; status, Log and result change in the pull request that does the work, a Remaining: line keeps a task Doing, and harness check validates the store. There is no generated index."
status: Accepted            # Accepted | Replaced
date: 2026-12-14
decided_by: engineer
since: 0.10.0               # the harness version that added this record
changed: ""                 # the version in which it was replaced or redacted
replaces: [G-0012]
replaced_by: []
tags: [process]
---

# Context

G-0012 kept tasks as Markdown files with a generated index. Agents read and change them
well, but the list itself is static: nothing answers "what can start now", "what blocks
this" or "what is in progress" except an agent reading every file, and the index has to be
regenerated and committed by hand in every pull request that touches a task.

dex (dex.rip, the `@zeeg/dex` package, MIT) is a task tracker made for coding agents that
work across sessions. It keeps tasks in the repository, in `.dex/tasks.jsonl`, one JSON
object per line, sorted by id, so a pull request carries the change and parallel pull
requests rarely conflict. It knows started and completed, blockers and subtasks, and its
command line lists what is ready.

# Decision

- **The task list is dex's in-repo store**, `.dex/tasks.jsonl`, committed. `@zeeg/dex` is a
  devDependency of every project, pinned like any other (G-0016); agents run
  `pnpm exec dex`.
- **One dex task per task.** Its name is the title, an imperative. Its description is the
  task template (`.harness/task-template.md`): a front matter with `summary`, `size`
  (G-0031) and `decisions`, then *Goal*, *Done when*, *Notes*, *Design*, *Test* and *Log*.
  Every task has a *Done when* check. A dex subtask is a step of its task and needs none.
- **Status comes from dex:** *Open* (not started), *Doing* (`dex start`), *Done*
  (`dex complete` with the pull request URLs as its result), *Dropped* (completed with a
  result that starts with `Dropped:`). What must be Done first is a dex blocker.
- **Ids stay `T-NNNN`.** `harness task new` takes the next one; the task files of G-0012
  keep theirs when `harness tasks-to-dex` moves them.
- **Text that spans lines goes through `harness task`** (`new`, `text`, `describe`, `log`),
  which writes the store the way dex does. dex's own flags take one line: on Windows a
  multi-line argument to `pnpm exec dex` fails. Nobody edits the store by hand.
- **A task's status, Log and result move in the same pull request as the work,** for every
  task that pull request carries, as before.
- **Checks a human must do afterwards go on a `Remaining:` line:** the task stays *Doing*
  and its last Log line starts the open items with `Remaining:` (G-0013 reads it there).
- **A human's confirmation is recorded right away,** in the session where it is given.
- **There is no generated index.** `harness check` (in CI) validates the store instead: every
  line parses, ids are unique, every task has a name and a *Done when*, a known size, a Log
  once it is Doing or Done, and blockers and parents that exist; and `@zeeg/dex` is a
  devDependency. It fails while task files are left in `docs/tasks/`.
- **dex's sync to GitHub Issues or Shortcut stays off**, and its centralized storage is not
  used: the repository is the record.

# Rationale

dex gives agents the queries the files lacked (ready, blocked, in progress) without giving
up what G-0012 was for: the record lives next to the code, changes in the pull request that
does the work, and is checked in CI. Keeping the template's sections inside the description
keeps every role's result in one place, as before. Reading and writing the JSONL directly
keeps the harness free of a runtime dependency on dex, and keeps working on Windows.

# Consequences

- Projects gain `@zeeg/dex` as a devDependency; `harness init` adds it, the templates carry
  it, and `harness check` fails without it. dex needs Node 24 or later, as the templates do.
- Updating a project to this version: run `pnpm exec harness tasks-to-dex` once; it moves
  the task files into the store and removes them with the generated index and the old
  template. `harness tasks-index` is gone.
- Where other records say "the task file", read "the task's description in dex".
- `dex show <id> --full` and `dex list` replace reading `docs/tasks/index.md`. The store is less
  readable on GitHub than a Markdown index; `pnpm exec dex list --all` gives the overview.

# Guidance for agents

- Start a session with `pnpm exec dex list` (what is in progress and open) and
  `pnpm exec dex list --ready` (what can start).
- Never edit `.dex/tasks.jsonl` by hand. Write a task with
  `pnpm exec harness task new "<title>" --from <file>`; change a section with
  `harness task text`, an edit, and `harness task describe`; add a Log line with
  `harness task log <id> <role> "<text>"`; start and finish with `dex start` and
  `dex complete <id> --result "<PR URLs>" --no-commit`.
- Done only after the check ran, with its actual output in the task's *Test* or *Log*.
- Commit `.dex/tasks.jsonl` with the work, and run `pnpm exec harness check`.
