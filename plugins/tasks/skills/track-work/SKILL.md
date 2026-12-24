---
name: track-work
description: Keep tasks.tricked.dev up to date while working on a project. Use when the user asks to track progress in tasks, to keep the board up to date, to plan work as an epic, or when starting work on a task number.
---

# Track work in tasks

Use the `tasks` skill for installing, signing in and command details.

## Before starting

1. Run `tasks list --json` and look for an epic for this project or goal. Reuse it when it exists.
2. Otherwise create one: `tasks new "<project or goal>" --type epic -d "<one paragraph: what and why>"`.
3. Break the work into stories or tasks under it with `--parent <epic>`, one per piece that can be finished and checked on its own. Keep titles short and concrete.

## While working

- Starting a piece of work: `tasks start <n>`.
- Something blocks it (needs the user, a decision, a permission): `tasks move <n> Waiting` and a comment saying exactly what is needed.
- A decision, finding or result worth keeping: `tasks comment <n> -` with a few lines of Markdown, with file paths, commands and numbers. No progress chatter.
- Finished and checked: `tasks done <n>`. Only mark done what was verified, and say in a comment how it was checked.
- New work found along the way: create it under the same epic instead of widening the current task.

## Ending a session

- Leave every task you touched in the right status.
- Comment on the epic with what is done, what is left and what needs the user, in a short list.
- Tell the user the epic number and the open items.
