---
name: tasks
description: Read, create and update tasks, epics, comments and history in tasks.tricked.dev with the `tasks` CLI. Use when the user mentions tasks, the task board, a task number like #42, an epic, or asks to track, plan or log work.
---

# tasks CLI

## Install and sign in

1. This plugin puts `tasks` on PATH and updates it together with these skills. It needs `bun`. Outside Claude Code it can be installed with `bun add -g github:Tricked-dev/tasks`. For Codex or Antigravity, then run `tasks skills install codex` or `tasks skills install antigravity`.
2. Check the login with `tasks whoami`. Exit code 2 means not signed in.
3. To sign in, run `tasks login --no-open --name "Claude: <project>"` in the background; the name shows in task history. It prints a link and a code, then waits up to 10 minutes. Give the user the link and the code, ask them to open it and approve, and wait for the command to print `Signed in`. Never approve it yourself.
4. Cloud threads lose the saved login. For a whole project, the user signs in once and puts the output of `tasks token` in the project's `TASKS_TOKEN` environment variable. `--scope "epic = 12"` on `tasks login` limits a shared login to that part of the board. Never print the token in chat or write it to a file in the project.

## Commands

| Goal | Command |
| --- | --- |
| Open tasks | `tasks list` (add `--all` for done ones, a query to search, `--view mine` for a saved view, `--json` for data) |
| One task | `tasks show 42` or `tasks show 42 --json` |
| Create | `tasks new "Title" -d "Markdown" --type epic`; `--template bug` starts from a template (`tasks templates`) |
| Create under an epic or story | `tasks new "Title" --parent 12` |
| Change fields | `tasks edit 42 -t "New title" -p high --tag api --due friday` |
| Reminders, repeats, checklists | `--remind 1h`, `--repeat weekly`, `--check "item"`, `--tick 2` on `new` or `edit` |
| Search | `tasks list 'epic = 12 and tag = waiting'`, `parent = #13`, `due < friday`, `assignee is empty`; an unknown field is an error |
| Status | `tasks start 42`, `tasks done 42`, `tasks reopen 42`, `tasks cancel 42` |
| Board column | `tasks move 42 Waiting`; `tasks columns` lists them, `tasks columns add Waiting --after Doing` adds one |
| Relations | `tasks link 42 blocks 43` (or `blocked-by`, `duplicates`, `relates`), `tasks link 42 <url>`; `tasks unlink 42 43` |
| Branch name | `tasks branch 42` |
| Archive | `tasks archive 42`, `tasks unarchive 42`; `tasks list --archived` |
| Comment | `tasks comment 42 "text"`, or pipe Markdown with `tasks comment 42 -` |
| Comments | `tasks comments 42`, then `tasks comment 42 --edit ID "text"`, `--delete ID` or `--reply ID "text"` |
| Customer | `tasks edit 42 --customer Acme`; `tasks customers` lists them |
| Board | `tasks boards` lists them; `--board <id>` on `new` or `edit`; `tasks list "board = <id>"` |
| People | `tasks edit 42 --assignee Ann`; `tasks people`, `tasks people add Ann`, `tasks people rename Ann Anna` |
| Fields | `tasks edit 42 -F name=value`; `tasks tags` lists tags |
| Long description | `tasks edit 42 -d @notes.md` or `-d -` from stdin |
| History | `tasks history 42`; `tasks stats 30` for flow and cycle time |
| Attach files | `tasks attach 42 screenshot.png log.txt` |
| Delete | `tasks rm 42 --yes` |
| Follow changes live | `tasks watch` (a query limits tasks, `-f status` limits fields, `--json` gives one line per change) |

- Task numbers can be written as `42` or `#42`.
- Descriptions and comments are Markdown. In text, `#42` links to another task.
- Types are levels: an epic holds stories or features, those hold tasks. A child must sit under a higher level, so set `--type` before `--parent` when the server refuses.
- Use `--json` and `jq` when you need exact values.
- Every change is recorded in the task's history with "via cli", so there is no need to repeat it in comments.

## Errors

- Exit code 2: not signed in or the login ended. Sign in again as above.
- "Sign in again in the web app": Stalwart ended the user's session. Ask the user to open tasks.tricked.dev once. Nothing is lost.
- "The task kept changing": someone edited it at the same time. Run the command again.
