// 0.3 project tools: backlog, sprint management and reports, releases,
// roadmap and milestones, reports and board metrics, issue history, bulk
// changes, cloning, dashboards, saved filters and project discussion.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Ctx, type Named, type PmMeta, UNTRUSTED_NOTE, UserError, compact, day, defineTool, htmlToText, idOf, nameOf, pick, pickPerson, rowsOf, textToHtml } from "./common.js";
import { issueCard } from "./pm.js";

const KEY = z.string().min(2).max(40).describe('Issue key, e.g. "ABC-123"');
const PROJECT = z.string().min(1).max(40).describe('Project key, e.g. "ABC"');
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const enc = encodeURIComponent;

const projectOf = async (c: Ctx, key: string) => {
  const p = (await c.jt.get(`/pm/projects/${enc(key)}`)).data;
  if (!p?._id) throw new UserError(`Project ${key} not found or not visible to you.`);
  return p;
};
const sprintsOf = async (c: Ctx, project: string) => rowsOf(await c.jt.get(`/pm/projects/${enc(project)}/sprints`));
const findSprint = async (c: Ctx, project: string, sprint?: string) => {
  const list = await sprintsOf(c, project);
  if (!sprint) {
    const active = list.find((s) => s.status === "active");
    if (!active) throw new UserError(`${project} has no active sprint; name one. Sprints: ${list.map((s) => s.name).join(", ") || "none"}.`);
    return active;
  }
  return pick(list, sprint, "sprint");
};
const versionsOf = async (c: Ctx, project: string) => rowsOf(await c.jt.get(`/pm/projects/${enc(project)}/versions`));
const issueId = async (c: Ctx, key: string) => {
  const i = (await c.jt.get(`/pm/issues/${enc(key)}`)).data;
  if (!i?._id) throw new UserError(`Issue ${key} not found.`);
  return { id: idOf(i), issue: i };
};
const boardOf = async (c: Ctx, project: string, board?: string) => {
  const boards = rowsOf(await c.jt.get(`/pm/projects/${enc(project)}/boards`));
  if (!boards.length) throw new UserError(`${project} has no boards you can see.`);
  return board ? pick(boards, board, "board") : boards.find((b) => b.isDefault) || boards[0];
};
const sprintRow = (s: any) => compact({ id: idOf(s), sprint: s.name, status: s.status, goal: s.goal, starts: day(s.startDate), ends: day(s.endDate) });

/** Strip ids and huge arrays from report payloads so Claude gets readable numbers. */
const tidy = (v: any, depth = 0): any => {
  if (Array.isArray(v)) return v.slice(0, 60).map((x) => tidy(x, depth + 1));
  if (v && typeof v === "object") {
    if (depth > 6) return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (["_id", "__v", "clientId", "rev", "projectId", "workflowId"].includes(k)) continue;
      if (/Id$/.test(k) && typeof x === "string" && /^[a-f0-9]{24}$/i.test(x)) continue;
      const t = tidy(x, depth + 1);
      if (t !== undefined && t !== null && t !== "") out[k] = t;
    }
    return out;
  }
  return v;
};

export const registerPmPlanTools = (server: McpServer, ctx: Ctx) => {
  // ================================================================ reads

  defineTool(server, ctx, {
    name: "pm_backlog",
    title: "Backlog",
    description: "A project's backlog as on the Backlog page: each open sprint (active and future) with its issues, points and remaining hours, then the backlog itself in rank order.",
    input: {
      project: PROJECT,
      text: z.string().max(200).optional().describe("Only issues matching this text"),
      per_section: z.number().int().min(1).max(200).optional().describe("Issues per section (default 30)"),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const r = (await c.jt.get(`/pm/projects/${enc(a.project)}/backlog`, { text: a.text, limit: a.per_section ?? 30 })).data || {};
      const section = (s: any) => compact({ total: s.total, points: s.points || undefined, remainingHours: s.remainingHours || undefined, issues: (s.issues || []).map((i: any) => issueCard(i, m)) });
      return {
        sprints: (r.sprints || []).map((s: any) => ({ ...sprintRow(s.sprint), ...section(s) })),
        backlog: section(r.backlog || {}),
        epics: (r.epics || []).slice(0, 40).map((e: any) => compact({ key: e.key, summary: e.summary, progress: e.progress ?? e.totals })),
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_sprint_report",
    title: "Sprint report",
    description: "Numbers for one sprint (default: the active one): burndown, burnup, completion (done vs not done, added/removed during the sprint) or the planning view (capacity per person).",
    input: {
      project: PROJECT,
      sprint: z.string().optional().describe("Sprint name or id (default: active sprint)"),
      kind: z.enum(["completion", "burndown", "burnup", "planning"]).optional().describe('Default "completion"'),
      unit: z.enum(["points", "issues", "hours"]).optional().describe("For burndown/burnup (default points)"),
    },
    run: async (a, c) => {
      const s = await findSprint(c, a.project, a.sprint);
      const kind = a.kind || "completion";
      const r = await c.jt.get(`/pm/sprints/${idOf(s)}/${kind}`, kind === "burndown" || kind === "burnup" ? { unit: a.unit || "points" } : undefined);
      return { sprint: sprintRow(s), [kind]: tidy(r.data) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_report",
    title: "Project report",
    description:
      "JustTawk's Project Reports: project (summary), issues (counts grouped by a field), sprint, burndown, velocity, release, workload (per person), time (logged hours), bugs, completion. Leave project empty for all projects you can report on.",
    input: {
      name: z.enum(["project", "issues", "sprint", "burndown", "velocity", "release", "workload", "time", "bugs", "completion"]),
      project: PROJECT.optional(),
      from: DATE.optional().describe("Start of the period (default 30 days ago)"),
      to: DATE.optional(),
      group_by: z.string().optional().describe('For "issues"/"time": e.g. status, type, priority, assignee'),
      sprint: z.string().optional().describe('For "sprint"/"burndown": sprint name (needs project)'),
      interval: z.enum(["day", "week", "month"]).optional(),
    },
    run: async (a, c) => {
      const q: Record<string, string | undefined> = { from: a.from, to: a.to, groupBy: a.group_by, interval: a.interval };
      if (a.project) q.projectId = idOf(await projectOf(c, a.project));
      if (a.sprint) {
        if (!a.project) throw new UserError("Give the project too when naming a sprint.");
        q.sprintId = idOf(await findSprint(c, a.project, a.sprint));
      }
      const r = await c.jt.get(`/pm/reports/${a.name}`, q);
      return { report: a.name, project: a.project ?? "all", data: tidy(r.data) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_board_metrics",
    title: "Board metrics",
    description:
      "Flow numbers for a project's board: velocity (last sprints), cycle-time, lead-time, throughput, wip (work in progress per column), aging-items (cards stuck longest), cumulative-flow, control-chart.",
    input: {
      project: PROJECT,
      metric: z.enum(["velocity", "cycle-time", "lead-time", "throughput", "wip", "aging-items", "cumulative-flow", "control-chart"]),
      board: z.string().optional().describe("Board name if the project has several"),
      from: DATE.optional(),
      to: DATE.optional(),
    },
    run: async (a, c) => {
      const b = await boardOf(c, a.project, a.board);
      const r = await c.jt.get(`/pm/boards/${idOf(b)}/${a.metric}`, { from: a.from, to: a.to });
      return { board: b.name, metric: a.metric, data: tidy(r.data) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_roadmap",
    title: "Roadmap",
    description: "A project's roadmap: epics with dates and progress, and milestones with their progress and status.",
    input: { project: PROJECT },
    run: async (a, c) => {
      const [r, ms] = await Promise.all([
        c.jt.get(`/pm/projects/${enc(a.project)}/roadmap`),
        c.jt.get(`/pm/projects/${enc(a.project)}/milestones`).catch(() => null),
      ]);
      const d = r.data || {};
      const epics = rowsOf(d.epics ?? d.items ?? d);
      return {
        epics: epics.slice(0, 60).map((e: any) => compact({ key: e.key, summary: e.summary, starts: day(e.startDate), due: day(e.dueDate ?? e.endDate), progress: tidy(e.progress ?? e.totals), status: e.statusCategory })),
        milestones: rowsOf(ms).map((x: any) => compact({ id: idOf(x), name: x.name, due: day(x.dueDate), status: x.status, owner: x.owner?.name, progress: tidy(x.progress ?? x.totals) })),
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_releases",
    title: "Releases",
    description: "A project's versions (releases): status, dates, and how many of their issues are done.",
    input: { project: PROJECT },
    run: async (a, c) =>
      (await versionsOf(c, a.project)).map((v) =>
        compact({ id: idOf(v), name: v.name, status: v.status, starts: day(v.startDate), releaseDate: day(v.releaseDate), released: day(v.releasedAt), description: v.description, progress: tidy(v.progress ?? v.totals ?? v.counts) }),
      ),
  });

  defineTool(server, ctx, {
    name: "pm_issue_history",
    title: "Issue history",
    description: "Everything that happened to an issue (who changed what, when) plus the time logged on it.",
    input: { key: KEY, limit: z.number().int().min(1).max(300).optional().describe("Default 50") },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const [h, w] = await Promise.all([c.jt.get(`/pm/issues/${enc(a.key)}/history`, { limit: a.limit ?? 50 }), c.jt.get(`/pm/issues/${enc(a.key)}/worklogs`).catch(() => null)]);
      const show = (v: unknown) => (typeof v === "string" ? nameOf(m.statuses, v) ?? nameOf(m.priorities, v) ?? nameOf(m.issueTypes, v) ?? nameOf(m.people as Named[], v) ?? v : v && typeof v === "object" ? ((v as any).name ?? (v as any).key ?? undefined) : v);
      const logs = rowsOf(w);
      return {
        key: a.key,
        history: rowsOf(h).map((x) => compact({ at: x.createdAt, by: x.actor?.name, action: x.action, field: x.field, from: show(x.from), to: show(x.to), viaConnector: x.meta?.via ? true : undefined })),
        timeLogged: compact({
          totalMinutes: logs.reduce((s, x) => s + (Number(x.duration ?? x.minutes) || 0), 0) || undefined,
          entries: logs.slice(0, 30).map((x) => compact({ by: x.author?.name ?? x.user?.name, minutes: x.duration ?? x.minutes, on: day(x.startedAt ?? x.createdAt), note: htmlToText(x.description, 300) })),
        }),
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_dashboards",
    title: "Dashboards",
    description: "PM dashboards you can see; give one by name to get each widget's current numbers.",
    input: { dashboard: z.string().optional().describe("Dashboard name or id") },
    run: async (a, c) => {
      const list = rowsOf(await c.jt.get("/pm/dashboards"));
      if (!a.dashboard) return list.map((d) => compact({ id: idOf(d), name: d.name, widgets: (d.widgets || []).length, mine: d.mine || undefined }));
      const d = pick(list, a.dashboard, "dashboard");
      const full = (await c.jt.get(`/pm/dashboards/${idOf(d)}`)).data || d;
      const widgets = (full.widgets || []).slice(0, 12);
      const data = await Promise.all(widgets.map((w: any) => c.jt.get(`/pm/dashboards/${idOf(d)}/widgets/${idOf(w)}`).then((r) => r.data, (e) => ({ error: e.message }))));
      return { dashboard: full.name, widgets: widgets.map((w: any, i: number) => compact({ title: w.title || w.type, type: w.type, data: tidy(data[i]) })) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_saved_filters",
    title: "Saved filters",
    description: "Saved issue filters (your own and shared ones). Give a filter's name to run it and get its issues.",
    input: { filter: z.string().optional().describe("Filter name to run"), limit: z.number().int().min(1).max(100).optional() },
    run: async (a, c) => {
      const list = rowsOf(await c.jt.get("/pm/filters"));
      if (!a.filter) return list.map((f) => compact({ name: f.name, shared: f.visibility === "shared" || undefined, starred: f.starred || undefined, owner: f.owner?.name }));
      const f: any = pick(list, a.filter, "filter");
      const m = await c.lookups.pm();
      const r = await c.jt.post("/pm/issues/search", { query: f.query || {}, limit: a.limit ?? 25 });
      const d = r.data || {};
      return { filter: f.name, total: d.total ?? r.pagination?.total, issues: rowsOf(d.rows ? d : r).map((i) => issueCard(i, m)) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_discussion",
    title: "Project discussion",
    description: "Recent messages in a project's discussion tab.",
    input: { project: PROJECT, limit: z.number().int().min(1).max(100).optional().describe("Default 20") },
    run: async (a, c) => {
      const r = await c.jt.get(`/pm/projects/${enc(a.project)}/discussion`, { limit: a.limit ?? 20 });
      return { note: UNTRUSTED_NOTE, messages: rowsOf(r).map((x) => compact({ id: idOf(x), at: x.createdAt, by: x.author?.name, text: htmlToText(x.body || x.bodyText, 1500), replies: x.replyCount || undefined })) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_project_files",
    title: "Project files",
    description: "Files uploaded to a project (name, size, who and when).",
    input: { project: PROJECT, search: z.string().max(200).optional() },
    run: async (a, c) => {
      const r = await c.jt.get(`/pm/projects/${enc(a.project)}/files`, { q: a.search });
      const d = r.data || {};
      return {
        folders: (d.folders || []).map((f: any) => f.name ?? f),
        files: rowsOf(d.files ? { data: d.files } : r).slice(0, 100).map((f: any) => compact({ name: f.name || f.originalName, sizeKb: f.size ? Math.round(f.size / 1024) : undefined, by: f.uploadedBy?.name ?? f.author?.name, at: day(f.createdAt), issue: f.issueKey })),
      };
    },
  });

  // ================================================================ changes

  defineTool(server, ctx, {
    name: "pm_manage_sprint",
    title: "Manage sprint",
    write: true,
    target: (a) => `${a.project}:${a.action}`,
    description:
      'Create, edit, start, complete, cancel or duplicate a sprint. Completing moves unfinished issues to the backlog, the next sprint, a new sprint, or a named future sprint. Starting/completing needs the sprint-admin permission and notifies the project members.',
    input: {
      project: PROJECT,
      action: z.enum(["create", "update", "start", "complete", "cancel", "duplicate"]),
      sprint: z.string().optional().describe("Sprint name or id (not for create)"),
      name: z.string().max(120).optional(),
      goal: z.string().max(1000).optional(),
      start_date: DATE.optional(),
      end_date: DATE.optional(),
      move_open_to: z.string().optional().describe('On complete/cancel: "backlog" (default), "next", "new" or a future sprint name'),
    },
    run: async (a, c) => {
      const dates = compact({ name: a.name, goal: a.goal, startDate: a.start_date, endDate: a.end_date });
      if (a.action === "create") {
        const r = await c.jt.post(`/pm/projects/${enc(a.project)}/sprints`, dates);
        return { result: `Sprint created`, sprint: sprintRow(r.data) };
      }
      if (!a.sprint) throw new UserError("Name the sprint.");
      const s = pick(await sprintsOf(c, a.project), a.sprint, "sprint");
      const sid = idOf(s);
      let moveTo: string | undefined;
      if (a.move_open_to && !["backlog", "next", "new"].includes(a.move_open_to)) moveTo = idOf(pick((await sprintsOf(c, a.project)).filter((x) => x.status === "future"), a.move_open_to, "future sprint"));
      else moveTo = a.move_open_to;
      const r =
        a.action === "update"
          ? await c.jt.patch(`/pm/sprints/${sid}`, dates)
          : a.action === "start"
            ? await c.jt.post(`/pm/sprints/${sid}/start`, dates)
            : a.action === "complete"
              ? await c.jt.post(`/pm/sprints/${sid}/complete`, compact({ moveTo }))
              : a.action === "cancel"
                ? await c.jt.post(`/pm/sprints/${sid}/cancel`, compact({ moveTo }))
                : await c.jt.post(`/pm/sprints/${sid}/duplicate`);
      const d = r.data?.sprint ?? r.data;
      return { result: `${a.action} done`, sprint: d?.name ? sprintRow(d) : sprintRow(s), details: d?.name ? undefined : tidy(r.data) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_rank_issues",
    title: "Reorder backlog",
    write: true,
    target: (a) => a.project,
    description: "Put issues in a new place in the backlog order (before or after another issue), and optionally move them into a sprint or back to the backlog at the same time.",
    input: {
      project: PROJECT,
      keys: z.array(KEY).min(1).max(50).describe("Issues to move, in the order you want them"),
      before: KEY.optional().describe("Place them just before this issue"),
      after: KEY.optional().describe("Place them just after this issue"),
      sprint: z.string().optional().describe('Also move them into this sprint, or "backlog"'),
    },
    run: async (a, c) => {
      if (a.before && a.after) throw new UserError("Give before or after, not both.");
      if (!a.before && !a.after && a.sprint === undefined) throw new UserError("Say where: before, after, or a sprint.");
      const ids = await Promise.all(a.keys.map(async (k: string) => (await issueId(c, k)).id));
      const body: Record<string, unknown> = { issueIds: ids };
      if (a.before) body.beforeId = (await issueId(c, a.before)).id;
      if (a.after) body.afterId = (await issueId(c, a.after)).id;
      if (a.sprint !== undefined) body.sprintId = /^backlog$/i.test(a.sprint) ? null : idOf(pick(await sprintsOf(c, a.project), a.sprint, "sprint"));
      await c.jt.post(`/pm/projects/${enc(a.project)}/rank`, body);
      return { result: `Reordered ${a.keys.join(", ")}${a.before ? ` before ${a.before}` : a.after ? ` after ${a.after}` : ""}${a.sprint !== undefined ? ` (now in ${a.sprint})` : ""}` };
    },
  });

  defineTool(server, ctx, {
    name: "pm_manage_release",
    title: "Manage release",
    write: true,
    target: (a) => `${a.project}:${a.action}`,
    description:
      "Create or edit a version (release), put issues into it, or release it. Releasing can move unfinished issues to another version. Release changes notify the project members.",
    input: {
      project: PROJECT,
      action: z.enum(["create", "update", "add_issues", "release", "archive"]),
      version: z.string().optional().describe("Version name or id (not for create)"),
      name: z.string().max(80).optional(),
      description: z.string().max(5000).optional(),
      start_date: DATE.optional(),
      release_date: DATE.optional(),
      issues: z.array(KEY).max(100).optional().describe("For add_issues: issue keys"),
      move_unresolved_to: z.string().optional().describe("On release: version name for unfinished issues (default: leave them)"),
      release_notes: z.string().max(50000).optional(),
      release_unfinished: z.boolean().optional().describe("On release: release even if some issues are not done (default false: report them instead)"),
    },
    run: async (a, c) => {
      const fields = compact({ name: a.name, description: a.description, startDate: a.start_date, releaseDate: a.release_date, releaseNotes: a.release_notes });
      if (a.action === "create") {
        const r = await c.jt.post(`/pm/projects/${enc(a.project)}/versions`, fields);
        return { result: "Version created", version: compact({ id: idOf(r.data), name: r.data?.name, status: r.data?.status }) };
      }
      if (!a.version) throw new UserError("Name the version.");
      const all = await versionsOf(c, a.project);
      const v = pick(all, a.version, "version");
      if (a.action === "add_issues") {
        if (!a.issues?.length) throw new UserError("List the issues to add.");
        const ids = await Promise.all(a.issues.map(async (k: string) => (await issueId(c, k)).id));
        const r = await c.jt.post("/pm/issues/bulk", { ids, op: "fixVersion", params: { versionIds: [idOf(v)] } });
        return { result: `Fix version ${v.name} set`, results: rowsOf(r).map((x) => compact({ ok: x.ok, error: x.error })) };
      }
      if (a.action === "release") {
        const move = a.move_unresolved_to ? idOf(pick(all, a.move_unresolved_to, "version")) : null;
        const r = await c.jt.post(`/pm/versions/${idOf(v)}/release`, compact({ force: a.release_unfinished === true || undefined, moveUnresolvedTo: move, releaseNotes: a.release_notes }));
        if (r.data?.released === false) return { result: `${v.name} NOT released`, warning: r.data.warning, unfinished: (r.data.unresolved || []).map((i: any) => `${i.key} ${i.summary}`), hint: "Use move_unresolved_to, or release_unfinished: true" };
        return { result: `${v.name} released` };
      }
      const r = await c.jt.patch(`/pm/versions/${idOf(v)}`, a.action === "archive" ? { status: "archived" } : fields);
      return { result: a.action === "archive" ? `${v.name} archived` : `${v.name} updated`, version: compact({ name: r.data?.name, status: r.data?.status, releaseDate: day(r.data?.releaseDate) }) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_manage_milestone",
    title: "Manage milestone",
    write: true,
    target: (a) => a.project,
    description: "Create or edit a roadmap milestone: name, due date, owner, status (open, done, missed).",
    input: {
      project: PROJECT,
      milestone: z.string().optional().describe("Existing milestone name or id (empty = create a new one)"),
      name: z.string().max(120).optional(),
      description: z.string().max(2000).optional(),
      due_date: DATE.optional(),
      owner: z.string().optional().describe('"me", a name or an email'),
      status: z.enum(["open", "done", "missed"]).optional(),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const body: Record<string, unknown> = compact({ name: a.name, description: a.description, dueDate: a.due_date, status: a.status });
      if (a.owner) body.ownerId = pickPerson(m.people, a.owner, String(m.me?.id));
      if (!a.milestone) {
        if (!a.name) throw new UserError("A new milestone needs a name.");
        const r = await c.jt.post(`/pm/projects/${enc(a.project)}/milestones`, body);
        return { result: "Milestone created", milestone: compact({ id: idOf(r.data), name: r.data?.name, due: day(r.data?.dueDate), status: r.data?.status }) };
      }
      const list = rowsOf(await c.jt.get(`/pm/projects/${enc(a.project)}/milestones`));
      const ms = pick(list, a.milestone, "milestone");
      const r = await c.jt.patch(`/pm/milestones/${idOf(ms)}`, body);
      return { result: "Milestone updated", milestone: compact({ name: r.data?.name, due: day(r.data?.dueDate), status: r.data?.status }) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_bulk_update",
    title: "Bulk update issues",
    write: true,
    target: (a) => `${a.change}:${a.keys?.length}`,
    description:
      "Apply one change to many issues at once: assign, priority, sprint, labels (add/remove), flag/unflag, due date, story points, epic, archive/unarchive. Each issue is checked against your permissions; the result lists any that failed.",
    input: {
      keys: z.array(KEY).min(1).max(100),
      change: z.enum(["assign", "priority", "sprint", "labels", "flag", "due_date", "story_points", "epic", "archive"]),
      value: z.string().optional().describe('assign: "me"/name/email/"none"; priority: name; sprint: name or "backlog"; due_date: YYYY-MM-DD or "none"; story_points: number; epic: epic key or "none"; flag/archive: "true"/"false"'),
      add_labels: z.array(z.string().max(60)).max(20).optional(),
      remove_labels: z.array(z.string().max(60)).max(20).optional(),
      reason: z.string().max(500).optional().describe("Flag reason"),
    },
    run: async (a, c) => {
      const m: PmMeta = await c.lookups.pm();
      const found = await Promise.all(a.keys.map((k: string) => issueId(c, k)));
      const ids = found.map((f) => f.id);
      const project = String(found[0].issue.key).split("-")[0];
      const v = a.value?.trim();
      const yes = (s?: string) => !/^(false|no|0|off)$/i.test(s ?? "true");
      let op: string;
      let params: Record<string, unknown> = {};
      switch (a.change) {
        case "assign":
          op = "assign";
          params = { assigneeId: pickPerson(m.people, v || "me", String(m.me?.id)) };
          break;
        case "priority":
          if (!v) throw new UserError("Give the priority.");
          op = "priority";
          params = { priorityId: idOf(pick(m.priorities, v, "priority")) };
          break;
        case "sprint":
          op = "sprint";
          params = { sprintId: !v || /^backlog$/i.test(v) ? null : idOf(pick(await sprintsOf(c, project), v, "sprint")) };
          break;
        case "labels":
          op = "labels";
          params = { add: a.add_labels || [], remove: a.remove_labels || [] };
          break;
        case "flag":
          op = "flag";
          params = { flagged: yes(v), reason: a.reason || "" };
          break;
        case "due_date":
          op = "dueDate";
          if (v && !/^none$/i.test(v) && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new UserError("Due date must be YYYY-MM-DD or none.");
          params = { dueDate: !v || /^none$/i.test(v) ? null : v };
          break;
        case "story_points":
          op = "storyPoints";
          params = { storyPoints: v === undefined || v === "" || /^none$/i.test(v) ? null : Number(v) };
          if (params.storyPoints !== null && Number.isNaN(params.storyPoints)) throw new UserError("Story points must be a number.");
          break;
        case "epic":
          op = "epic";
          params = { epicId: !v || /^none$/i.test(v) ? null : (await issueId(c, v)).id };
          break;
        default:
          op = "archive";
          params = { archived: yes(v) };
      }
      const r = await c.jt.post("/pm/issues/bulk", { ids, op, params });
      const keyOf = new Map(found.map((f, i) => [f.id, a.keys[i]]));
      const results = rowsOf(r).map((x) => compact({ issue: keyOf.get(String(x.id)) ?? x.key ?? x.id, ok: x.ok, error: x.error }));
      return { change: a.change, done: results.filter((x) => x.ok !== false).length, failed: results.filter((x) => x.ok === false) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_clone_issue",
    title: "Clone issue",
    write: true,
    target: (a) => a.key,
    description: "Copy an issue (same project) as a new issue, optionally with its sub-tasks and comments.",
    input: {
      key: KEY,
      summary: z.string().max(500).optional().describe('New summary (default "CLONE - <summary>")'),
      subtasks: z.boolean().optional(),
      comments: z.boolean().optional(),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const r = await c.jt
        .post(`/pm/issues/${enc(a.key)}/clone`, compact({ summary: a.summary, subtasks: a.subtasks, comments: a.comments }))
        .catch((e) => {
          // some JustTawk versions cannot clone an issue that has an assignee
          if (/unknown assignee/i.test(String(e?.message))) throw new UserError(`JustTawk could not clone ${a.key} because of its assignee (a known JustTawk bug). Workaround: create the copy with pm_create_issue, or unassign ${a.key} first.`);
          throw e;
        });
      return { result: `${a.key} cloned as ${r.data?.key}`, issue: issueCard(r.data || {}, m) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_post_discussion",
    title: "Post in project discussion",
    write: true,
    target: (a) => a.project,
    description: "Post a message in a project's discussion tab (visible to the project's members).",
    input: { project: PROJECT, message: z.string().min(1).max(10000) },
    run: async (a, c) => {
      const r = await c.jt.post(`/pm/projects/${enc(a.project)}/discussion`, { body: textToHtml(a.message) });
      return { result: "Posted", id: idOf(r.data) || undefined };
    },
  });
};
