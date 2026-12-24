#!/usr/bin/env bun
// @bun

import { chmod, mkdir, readFile, rm, writeFile } from "fs/promises";
import { homedir } from "os";
import { basename, dirname, join } from "path";
import { parseArgs } from "util";

class ApiError extends Error {
  status;
  title;
  detail;
  code;
  body;
  constructor(status, title, detail, code, body = {}) {
    super(detail ? `${title}: ${detail}` : title);
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.code = code;
    this.body = body;
  }
  get reconnect() {
    return this.code === "stalwart-reconnect";
  }
  get conflict() {
    return this.status === 412;
  }
}

class TasksClient {
  o;
  constructor(o = {}) {
    this.o = o;
  }
  async req(method, path, init = {}) {
    const headers = { Accept: "application/json", ...init.headers };
    if (this.o.token)
      headers.Authorization = `Bearer ${this.o.token}`;
    if (this.o.client === "cli")
      headers["X-Tasks-Client"] = "cli";
    if (method !== "GET") {
      const csrf = this.o.csrf?.();
      if (csrf)
        headers["X-CSRF-Token"] = csrf;
    }
    let body;
    if (init.body instanceof FormData)
      body = init.body;
    else if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.body);
    }
    const r = await (this.o.fetch ?? fetch)(`${this.o.baseUrl ?? ""}/api/v1${path}`, {
      method,
      headers,
      body,
      credentials: "same-origin"
    });
    if (!r.ok) {
      const p = await r.json().catch(() => ({}));
      const e = new ApiError(r.status, typeof p.title === "string" ? p.title : r.statusText, typeof p.detail === "string" ? p.detail : undefined, typeof p.code === "string" ? p.code : undefined, p);
      if (e.reconnect)
        this.o.onReconnect?.(e);
      throw e;
    }
    if (r.status === 204)
      return;
    return await r.json();
  }
  session() {
    return this.req("GET", "/session");
  }
  config() {
    return this.req("GET", "/config");
  }
  async tasks(q) {
    const out = [];
    let cursor = null;
    do {
      const qs = new URLSearchParams({ limit: "500" });
      if (q)
        qs.set("q", q);
      if (cursor)
        qs.set("cursor", cursor);
      const page = await this.req("GET", `/tasks?${qs}`);
      out.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }
  task(id) {
    return this.req("GET", `/tasks/${id}`);
  }
  async create(tree, idempotencyKey = crypto.randomUUID()) {
    const r = await this.req("POST", "/tasks", {
      body: tree,
      headers: { "Idempotency-Key": idempotencyKey }
    });
    return r.items;
  }
  update(id, patch, etag) {
    return this.req("PATCH", `/tasks/${id}`, { body: patch, headers: { "If-Match": etag } });
  }
  remove(id, etag) {
    return this.req("DELETE", `/tasks/${id}`, { headers: { "If-Match": etag } });
  }
  history(id, groups) {
    return this.req("GET", `/tasks/${id}/history${groups?.length ? `?group=${groups.join(",")}` : ""}`);
  }
  comment(id, body, idempotencyKey = crypto.randomUUID()) {
    return this.req("POST", `/tasks/${id}/comments`, {
      body: { body },
      headers: { "Idempotency-Key": idempotencyKey }
    });
  }
  attachments(id, trash = false) {
    return this.req("GET", `/tasks/${id}/attachments${trash ? "?trash=1" : ""}`).then((r) => r.items);
  }
  upload(id, files) {
    const form = new FormData;
    for (const f of files)
      form.append("file", f);
    return this.req("POST", `/tasks/${id}/attachments`, {
      body: form
    });
  }
  fetchPhoto(id, url) {
    return this.req("POST", `/tasks/${id}/attachments/fetch`, { body: { url } });
  }
  removeAttachment(id, file) {
    return this.req("DELETE", `/tasks/${id}/attachments/${file}`);
  }
  pendingLogin(code) {
    return this.req("GET", `/auth/cli/pending?code=${encodeURIComponent(code)}`);
  }
  approveLogin(code) {
    return this.req("POST", "/auth/cli/approve", { body: { code } });
  }
  restoreAttachment(id, file) {
    return this.req("POST", `/tasks/${id}/attachments/${file}/restore`);
  }
}

var DEFAULT_URL = "https://tasks.tricked.dev";
var VERSION = "0.1.0";
var configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tasks");
var credentialsPath = () => process.env.TASKS_CREDENTIALS || join(configDir(), "credentials.json");
async function loadCredentials() {
  if (process.env.TASKS_TOKEN)
    return { url: process.env.TASKS_URL || DEFAULT_URL, token: process.env.TASKS_TOKEN, access: "write" };
  try {
    const c = JSON.parse(await readFile(credentialsPath(), "utf8"));
    return { ...c, url: process.env.TASKS_URL || c.url };
  } catch {
    return null;
  }
}
async function saveCredentials(c) {
  const p = credentialsPath();
  await mkdir(dirname(p), { recursive: true, mode: 448 });
  await writeFile(p, `${JSON.stringify(c, null, 2)}
`, { mode: 384 });
  await chmod(p, 384);
}

class Fail extends Error {
  exitCode;
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}
var tty = process.stdout.isTTY && !process.env.NO_COLOR;
var paint = (code) => (s) => tty ? `\x1B[${code}m${s}\x1B[0m` : s;
var dim = paint("2");
var bold = paint("1");
var green = paint("32");
var yellow = paint("33");
var blue = paint("34");
var red = paint("31");
var STATUS = {
  "needs-action": "todo",
  "in-process": "doing",
  completed: "done",
  cancelled: "cancelled"
};
var STATUS_IN = {
  todo: "needs-action",
  "needs-action": "needs-action",
  doing: "in-process",
  "in-process": "in-process",
  "in-progress": "in-process",
  done: "completed",
  completed: "completed",
  cancelled: "cancelled",
  canceled: "cancelled"
};
var statusColor = (s) => s === "completed" ? green : s === "in-process" ? blue : s === "cancelled" ? dim : (x) => x;
async function client(need = "read") {
  const c = await loadCredentials();
  if (!c)
    throw new Fail("Not signed in. Run: tasks login", 2);
  if (need === "write" && c.access === "read")
    throw new Fail("This login is read-only. Run: tasks login", 2);
  return new TasksClient({ baseUrl: c.url, token: c.token, client: "cli" });
}
async function readStdin() {
  return (await new Response(Bun.stdin.stream()).text()).replace(/\n$/, "");
}
async function textArg(v) {
  if (v === undefined)
    return;
  if (v === "-")
    return readStdin();
  if (v.startsWith("@"))
    return readFile(v.slice(1), "utf8");
  return v;
}
var ref = (s) => {
  if (!s)
    throw new Fail("Give a task number, like: tasks show 42");
  return s.replace(/^#/, "");
};
function out(json, data, human) {
  if (json)
    console.log(JSON.stringify(data, null, 2));
  else
    human();
}
function line(t) {
  const parts = [
    dim(`#${t.number ?? "?"}`.padStart(5)),
    statusColor(t.status)(STATUS[t.status].padEnd(9)),
    t.priority !== "none" ? yellow(`!${t.priority[0]} `) : "   ",
    t.title
  ];
  const tags = [t.type !== "task" ? t.type : "", t.column ?? "", ...t.tags.map((x) => `#${x}`)].filter(Boolean);
  if (tags.length)
    parts.push(dim(` ${tags.join(" ")}`));
  if (t.due)
    parts.push(dim(` due ${t.due}`));
  return parts.join(" ");
}
function show(t, all) {
  const byUid = new Map(all.map((x) => [x.uid, x]));
  console.log(`${bold(`#${t.number} ${t.title}`)}`);
  const meta = [
    ["status", STATUS[t.status]],
    ["type", t.type],
    ["column", t.column],
    ["priority", t.priority !== "none" ? t.priority : undefined],
    ["due", t.due ?? undefined],
    ["start", t.start ?? undefined],
    ["tags", t.tags.length ? t.tags.join(", ") : undefined],
    ["assignees", t.assignees.length ? t.assignees.join(", ") : undefined],
    [
      "parent",
      t.parent ? `#${byUid.get(t.parent)?.number ?? t.parent} ${byUid.get(t.parent)?.title ?? ""}` : undefined
    ],
    ["progress", t.progress !== null ? `${t.progress}%` : undefined],
    ["rev", String(t.rev)]
  ];
  for (const [k, v] of meta)
    if (v)
      console.log(`${dim(k.padEnd(10))}${v}`);
  const children = all.filter((x) => x.parent === t.uid);
  if (children.length) {
    console.log(`
${bold("Subtasks")}`);
    for (const c of children)
      console.log(line(c));
  }
  if (t.checklist.length) {
    console.log(`
${bold("Checklist")}`);
    for (const c of t.checklist)
      console.log(`${c.done ? green("[x]") : "[ ]"} ${c.text}`);
  }
  if (t.description.trim())
    console.log(`
${t.description.trim()}`);
}
var TASK_OPTIONS = {
  title: { type: "string", short: "t" },
  description: { type: "string", short: "d" },
  status: { type: "string", short: "s" },
  priority: { type: "string", short: "p" },
  type: { type: "string" },
  column: { type: "string", short: "c" },
  parent: { type: "string" },
  due: { type: "string" },
  start: { type: "string" },
  tag: { type: "string", multiple: true },
  untag: { type: "string", multiple: true },
  assignee: { type: "string", multiple: true },
  progress: { type: "string" },
  estimate: { type: "string" },
  json: { type: "boolean" }
};
async function resolveColumn(api, name, board) {
  const { boards } = await api.config();
  const scope = boards.filter((b) => !board || b.id === board);
  const want = name.trim().toLowerCase();
  for (const b of scope) {
    const c = b.columns.find((x) => x.id.toLowerCase() === want || x.name.toLowerCase() === want);
    if (c)
      return c.id;
  }
  const names = [...new Set(scope.flatMap((b) => b.columns.map((c) => c.name)))].join(", ");
  throw new Fail(`No column ${name}. Columns: ${names}`);
}
async function resolveParent(api, v) {
  if (v === undefined)
    return;
  if (v === "" || v === "none")
    return null;
  return (await api.task(ref(v))).uid;
}
async function patchFrom(api, f, current) {
  const p = {};
  if (f.title !== undefined)
    p.title = f.title;
  const description = await textArg(f.description);
  if (description !== undefined)
    p.description = description;
  if (f.status !== undefined) {
    const s = STATUS_IN[f.status.toLowerCase()];
    if (!s)
      throw new Fail(`Unknown status ${f.status}. Use todo, doing, done or cancelled.`);
    p.status = s;
  }
  if (f.priority !== undefined) {
    const v = f.priority.toLowerCase();
    if (!["none", "low", "medium", "high"].includes(v))
      throw new Fail("Priority is none, low, medium or high.");
    p.priority = v;
  }
  if (f.type !== undefined)
    p.type = f.type;
  if (f.column !== undefined)
    p.column = await resolveColumn(api, f.column, current?.board);
  const parent = await resolveParent(api, f.parent);
  if (parent !== undefined)
    p.parent = parent;
  if (f.due !== undefined)
    p.due = f.due === "" || f.due === "none" ? null : f.due;
  if (f.start !== undefined)
    p.start = f.start === "" || f.start === "none" ? null : f.start;
  if (f.tag?.length || f.untag?.length) {
    const tags = new Set(current?.tags ?? []);
    for (const t of f.tag ?? [])
      tags.add(t.replace(/^#/, ""));
    for (const t of f.untag ?? [])
      tags.delete(t.replace(/^#/, ""));
    p.tags = [...tags];
  }
  if (f.assignee?.length)
    p.assignees = f.assignee.flatMap((a) => a.split(",")).filter(Boolean);
  if (f.progress !== undefined)
    p.progress = f.progress === "none" ? null : Number(f.progress);
  if (f.estimate !== undefined)
    p.estimate = Number(f.estimate);
  return p;
}
async function update(api, id, build) {
  for (let attempt = 0;attempt < 3; attempt++) {
    const t = await api.task(id);
    const patch = await build(t);
    if (!Object.keys(patch).length)
      throw new Fail("Nothing to change. See: tasks edit --help");
    try {
      return await api.update(id, patch, t.etag);
    } catch (e) {
      if (e instanceof ApiError && e.conflict && attempt < 2)
        continue;
      throw e;
    }
  }
  throw new Fail("The task kept changing; try again.");
}
function describe(e) {
  const v = (x) => {
    if (x === null || x === undefined || x === "")
      return dim("\u2014");
    const s = typeof x === "string" ? x : JSON.stringify(x);
    return s.length > 60 ? `${s.slice(0, 57)}\u2026` : s;
  };
  const who = e.by ? `${e.by.name} ` : "";
  const via = e.source ? dim(` via ${e.source}`) : "";
  if (e.kind === "created")
    return `${dim(new Date(e.at).toLocaleString())} ${who}created${via}`;
  const changes = (e.changes ?? []).map((c) => c.field === "description" ? "description" : `${c.field}: ${v(c.from)} \u2192 ${v(c.to)}`).join("; ");
  return `${dim(new Date(e.at).toLocaleString())} ${who}${e.kind}${changes ? ` ${changes}` : ""}${via}`;
}
var HELP = `tasks ${VERSION}

Usage: tasks <command> [options]

  login [--read] [--name N] [--url URL] [--no-open]   Sign in through a link opened in your browser
  login --code CODE                                   Sign in with a code from Settings
  logout                                              Forget the saved login
  whoami                                              Show who you are signed in as
  token                                               Print the saved token, for TASKS_TOKEN in CI or cloud machines

  list [query] [--all] [--json]                       Open tasks, or those matching a query
  show <n> [--json]                                   One task with subtasks and description
  new <title> [task options] [--json]                 Create a task
  edit <n> [task options] [--json]                    Change a task
  start <n> | done <n> | reopen <n> | cancel <n>      Change status
  move <n> <column>                                   Move to a board column
  comment <n> <text|-|@file>                          Add a comment (Markdown)
  history <n> [--json]                                What changed, by whom and when
  attach <n> <file...>                                Upload attachments
  rm <n> [--yes]                                      Delete a task
  open <n>                                            Open the task in the browser

Task options:
  -t, --title T  -d, --description TEXT|-|@file  -s, --status todo|doing|done|cancelled
  -p, --priority none|low|medium|high  -c, --column C  --type T  --parent N|none
  --due DATE|none  --start DATE|none  --tag T  --untag T  --assignee A  --progress 0-100  --estimate H

Environment: TASKS_TOKEN and TASKS_URL override the saved login; TASKS_CREDENTIALS moves the file
(default ${"$"}XDG_CONFIG_HOME/tasks/credentials.json).
`;
function openUrl(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  try {
    Bun.spawn([cmd, url], { stdout: "ignore", stderr: "ignore" });
    return true;
  } catch {
    return false;
  }
}
async function login(args) {
  const { values } = parseArgs({
    args,
    options: {
      read: { type: "boolean" },
      name: { type: "string" },
      url: { type: "string" },
      code: { type: "string" },
      "no-open": { type: "boolean" }
    }
  });
  const url = (values.url || process.env.TASKS_URL || DEFAULT_URL).replace(/\/$/, "");
  const name = values.name || `CLI on ${process.env.HOSTNAME || (await Bun.$`hostname`.quiet().nothrow().text()).trim() || "unknown"}`;
  const access = values.read ? "read" : "write";
  const post = async (path, body) => {
    const r = await fetch(`${url}/api/v1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  let token;
  let granted;
  if (values.code) {
    const r = await post("/auth/cli", { code: values.code, name });
    if (r.status !== 201)
      throw new Fail(String(r.body.detail ?? r.body.title ?? `Login failed (${r.status})`));
    token = String(r.body.token);
    granted = r.body.access;
  } else {
    const s = await post("/auth/cli/start", { name, access });
    if (s.status !== 201)
      throw new Fail(String(s.body.detail ?? s.body.title ?? `Login failed (${s.status})`));
    const link = String(s.body.url);
    console.error(`Open this link and approve code ${bold(String(s.body.code))}:

  ${link}
`);
    const headless = !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && process.platform === "linux";
    if (!values["no-open"] && !headless && process.stdin.isTTY)
      openUrl(link);
    const deadline = Date.now() + Number(s.body.expiresIn ?? 600) * 1000;
    const interval = Number(s.body.interval ?? 2) * 1000;
    for (;; ) {
      if (Date.now() > deadline)
        throw new Fail("The link expired. Run tasks login again.");
      await Bun.sleep(interval);
      const p = await post("/auth/cli/poll", { deviceCode: s.body.deviceCode });
      if (p.status === 201) {
        token = String(p.body.token);
        granted = p.body.access;
        break;
      }
      if (p.status === 428)
        continue;
      if (p.status === 429) {
        await Bun.sleep(interval);
        continue;
      }
      throw new Fail(String(p.body.detail ?? p.body.title ?? `Login failed (${p.status})`));
    }
  }
  const session = await new TasksClient({ baseUrl: url, token, client: "cli" }).session();
  await saveCredentials({ url, token, access: granted, user: session.user.name });
  console.error(`${green("Signed in")} as ${session.user.name} (${granted}). Saved to ${credentialsPath()}`);
}
async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h")
    return void process.stdout.write(HELP);
  if (cmd === "--version" || cmd === "-v" || cmd === "version")
    return void console.log(VERSION);
  switch (cmd) {
    case "login":
      return login(rest);
    case "logout": {
      await rm(credentialsPath(), { force: true });
      console.error("Signed out on this machine. Revoke the token in Settings to end it everywhere.");
      return;
    }
    case "whoami": {
      const c = await loadCredentials();
      const s = await (await client()).session();
      console.log(`${s.user.name} (${s.access}) on ${c.url}`);
      return;
    }
    case "token": {
      const c = await loadCredentials();
      if (!c)
        throw new Fail("Not signed in. Run: tasks login", 2);
      console.log(c.token);
      return;
    }
    case "list":
    case "ls": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { all: { type: "boolean", short: "a" }, json: { type: "boolean" } }
      });
      const api = await client();
      const q = positionals.join(" ") || undefined;
      let items = await api.tasks(q);
      if (!values.all && !q)
        items = items.filter((t) => t.status !== "completed" && t.status !== "cancelled");
      items.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
      return out(!!values.json, items, () => {
        if (!items.length)
          console.error(dim("No tasks."));
        for (const t of items)
          console.log(line(t));
      });
    }
    case "show": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean" } }
      });
      const api = await client();
      const t = await api.task(ref(positionals[0]));
      if (values.json)
        return out(true, t, () => {});
      show(t, await api.tasks());
      return;
    }
    case "new":
    case "add":
    case "create": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: TASK_OPTIONS });
      const title = values.title ?? positionals.join(" ");
      if (!title.trim())
        throw new Fail('Give a title, like: tasks new "Fix login"');
      const api = await client("write");
      const patch = await patchFrom(api, { ...values, title });
      const [t] = await api.create({ ...patch, title });
      return out(!!values.json, t, () => console.log(`${green("Created")} ${line(t)}`));
    }
    case "edit":
    case "update": {
      const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: TASK_OPTIONS });
      const api = await client("write");
      const t = await update(api, ref(positionals[0]), (cur) => patchFrom(api, values, cur));
      return out(!!values.json, t, () => console.log(`${green("Updated")} ${line(t)}`));
    }
    case "start":
    case "done":
    case "reopen":
    case "cancel": {
      const status = { start: "in-process", done: "completed", reopen: "needs-action", cancel: "cancelled" }[cmd];
      const api = await client("write");
      const ids = rest.filter((a) => !a.startsWith("-"));
      if (!ids.length)
        throw new Fail(`Give a task number, like: tasks ${cmd} 42`);
      for (const id of ids)
        console.log(line(await update(api, ref(id), () => ({ status }))));
      return;
    }
    case "move": {
      const [id, ...col] = rest;
      if (!col.length)
        throw new Fail("Give a column, like: tasks move 42 Doing");
      const api = await client("write");
      console.log(line(await update(api, ref(id), async (t) => ({ column: await resolveColumn(api, col.join(" "), t.board) }))));
      return;
    }
    case "comment": {
      const [id, ...text] = rest;
      const body = await textArg(text.join(" ") || "-");
      if (!body?.trim())
        throw new Fail("Give the comment text, or - to read it from stdin.");
      await (await client("write")).comment(ref(id), body);
      console.error(green("Commented"));
      return;
    }
    case "history":
    case "log": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean" } }
      });
      const h = await (await client()).history(ref(positionals[0]));
      return out(!!values.json, h, () => {
        for (const e of h.items)
          if (!e.kind.startsWith("comment"))
            console.log(describe(e));
        for (const c of h.comments)
          if (c.kind === "comment")
            console.log(`${dim(new Date(c.at).toLocaleString())} ${c.by?.name ?? ""} commented: ${(c.body ?? "").split(`
`)[0]}`);
        if (h.statusSpans.length) {
          console.log(`
${bold("Time in status")}`);
          for (const s of h.statusSpans) {
            const end = s.to ? new Date(s.to).getTime() : Date.now();
            const hours = (end - new Date(s.from).getTime()) / 3600000;
            console.log(`${String(STATUS[s.value] ?? s.value).padEnd(10)} ${hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} d`}${s.to ? "" : dim(" (now)")}`);
          }
        }
      });
    }
    case "attach": {
      const [id, ...files] = rest;
      if (!files.length)
        throw new Fail("Give one or more files, like: tasks attach 42 screenshot.png");
      const list = await Promise.all(files.map(async (f) => new File([await Bun.file(f).arrayBuffer()], basename(f), { type: Bun.file(f).type })));
      const r = await (await client("write")).upload(ref(id), list);
      for (const a of r.items)
        console.log(`${green("Attached")} ${a.name}`);
      for (const x of r.rejected)
        console.error(`${red("Rejected")} ${x.name}: ${x.detail}`);
      if (r.rejected.length)
        process.exitCode = 1;
      return;
    }
    case "rm":
    case "delete": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { yes: { type: "boolean", short: "y" } }
      });
      const api = await client("write");
      const t = await api.task(ref(positionals[0]));
      if (!values.yes) {
        if (!process.stdin.isTTY)
          throw new Fail("Add --yes to delete without asking.");
        const answer = prompt(`Delete #${t.number} ${t.title}? [y/N]`);
        if (answer?.toLowerCase() !== "y")
          return;
      }
      await api.remove(t.number ?? t.uid, t.etag);
      console.error(`${green("Deleted")} #${t.number}. History is kept.`);
      return;
    }
    case "open": {
      const c = await loadCredentials();
      const link = `${c?.url ?? DEFAULT_URL}/?task=${ref(rest[0])}`;
      if (!openUrl(link))
        console.log(link);
      return;
    }
    default:
      throw new Fail(`Unknown command ${cmd}. See: tasks --help`);
  }
}
main(process.argv.slice(2)).catch((e) => {
  if (e instanceof Fail) {
    console.error(red(e.message));
    process.exit(e.exitCode);
  }
  if (e instanceof ApiError) {
    if (e.status === 401)
      console.error(red("Your login is no longer valid. Run: tasks login"));
    else if (e.reconnect)
      console.error(red(`${e.message}
Sign in again in the web app once; nothing is lost.`));
    else
      console.error(red(e.message));
    process.exit(e.status === 401 ? 2 : 1);
  }
  if (e instanceof Error && "code" in e && e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    console.error(red(e.message));
    process.exit(64);
  }
  throw e;
});
