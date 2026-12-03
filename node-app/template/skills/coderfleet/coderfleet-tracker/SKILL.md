---
name: coderfleet-tracker
description: Where this project's tickets and specs live when you run inside CoderFleet - its task board. Use when a skill or the user says to publish to, fetch from or update "the issue tracker", create tickets or a spec, or set what blocks what.
---

# The issue tracker here is CoderFleet's task board

**The project's own tracker wins.** If this repository has `docs/agents/issue-tracker.md`, follow that file and ignore the rest of this one.

Otherwise tickets and specs are tasks on CoderFleet's task board, which the user sees in the App. You reach it with one script in the project directory:

```bash
node .coderfleet-tasks/taskboard/cf-task.mjs board <command>
```

(From a separate work directory, use the project's own path: the script is at `<project root>/.coderfleet-tasks/taskboard/cf-task.mjs`.)

## When a skill says "publish to the issue tracker"

Create a task. It prints the task's number; a new task shows on the board a few seconds later.

```bash
node .coderfleet-tasks/taskboard/cf-task.mjs board create "Title" \
  --goal-file /tmp/body.md \
  --standard "- [ ] Criterion one\n- [ ] Criterion two" \
  --parent <number> --blocked-by <number>,<number>
```

- **Body** → `--goal-file` (write the Markdown to a temp file outside the repo first) or `--goal "short text"`. For a ticket this is "What to build"; for a spec, the whole spec.
- **Acceptance criteria** → `--standard`, one `- [ ] ` line each, lines joined with `\n`. They are the only checklist the work is held to, so do not repeat them in the body.
- **A spec and its tickets** → publish the spec first, then each ticket with `--parent <the spec's number>`.
- **Blocking edges** → `--blocked-by` with the numbers of the tickets that must finish first. Publish blockers first so their numbers exist.
- There are no labels. Skip any step that applies a triage label: a task on the board is ready by construction.

## When a skill says "fetch the relevant ticket"

```bash
node .coderfleet-tasks/taskboard/cf-task.mjs board show <number>
node .coderfleet-tasks/taskboard/cf-task.mjs board list
```

`list` gives every task of this project with its number, status, parent and what still blocks it. The **frontier** is the tasks that are 待开始 and not blocked.

## What you do not do here

- You do not close, resolve or change the status of a task: the board does that when dispatched work is handed back, and the user decides the rest.
- You do not dispatch a task to anyone. The user (or 领航) does, from the App.
- Work you were dispatched reports through the commands in its own brief (`show`, `progress`, `check`, `done`), not through `board`.
