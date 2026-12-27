// Project tracker (JustTawk PM: projects, issues, comments, work logs).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type Ctx,
  type PmMeta,
  UNTRUSTED_NOTE,
  UserError,
  compact,
  day,
  defineTool,
  htmlToText,
  idOf,
  idsNamed,
  nameOf,
  pick,
  pickPerson,
  rowsOf,
  textToHtml,
} from "./common.js";
import { UPLOAD_MAX_MB, addUpload } from "../uploads.js";

const KEY = z.string().min(2).max(40).describe('Issue key, e.g. "ABC-123"');
const enc = encodeURIComponent;

export const issueCard = (i: any, m: PmMeta, projects?: Map<string, string>) =>
  compact({
    key: i.key,
    summary: i.summary,
    project: projects?.get(String(i.projectId)) ?? undefined,
    type: nameOf(m.issueTypes, i.typeId),
    status: nameOf(m.statuses, i.statusId),
    statusCategory: i.statusCategory,
    priority: nameOf(m.priorities, i.priorityId),
    assignee: i.assignee?.name ?? "Unassigned",
    due: day(i.dueDate),
    storyPoints: i.storyPoints ?? undefined,
    labels: i.labels,
    flagged: i.flagged || undefined,
    updated: day(i.updatedAt),
  });

const projectNames = (r: any) => new Map<string, string>((r?.projects || []).map((p: any) => [String(p._id), p.key]));

export const registerPmTools = (server: McpServer, ctx: Ctx) => {
  defineTool(server, ctx, {
    name: "pm_my_work",
    title: "My work",
    description:
      "The signed-in person's own JustTawk project work: open issues assigned to them, overdue, due today, current sprint, and issues they reported. Start here for 'what's on my plate' questions.",
    input: {},
    run: async (_a, c) => {
      const [m, r] = await Promise.all([c.lookups.pm(), c.jt.get("/pm/my-work")]);
      const d = r.data || {};
      const names = projectNames(d);
      const cards = (rows: any[] = [], n = 30) => rows.slice(0, n).map((i) => issueCard(i, m, names));
      return {
        person: m.me?.name,
        counts: d.counts,
        overdue: cards(d.overdue),
        dueToday: cards(d.dueToday),
        assignedToMe: cards(d.assigned, 50),
        currentSprint: cards(d.sprintWork),
        reportedByMe: cards(d.created, 15),
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_list_projects",
    title: "List projects",
    description: "Projects the signed-in person can see, with their keys (use the key in other tools).",
    input: { include_archived: z.boolean().optional().describe("Also list archived projects") },
    run: async (a, c) => {
      const r = await c.jt.get("/pm/projects", { includeArchived: a.include_archived ? "true" : undefined });
      return rowsOf(r).map((p) =>
        compact({ key: p.key, name: p.name, lead: p.lead?.name, visibility: p.visibility, status: p.status, archived: p.archivedAt ? true : undefined }),
      );
    },
  });

  defineTool(server, ctx, {
    name: "pm_search_issues",
    title: "Search issues",
    description:
      "Find issues across projects the person can see. Combine filters freely. Examples: overdue issues in ABC; unassigned bugs; everything assigned to a teammate that's in progress; issues updated in the last 7 days.",
    input: {
      project: z.string().optional().describe('Project key, e.g. "ABC"'),
      text: z.string().max(200).optional().describe("Words to find in summary/description"),
      assignee: z.string().optional().describe('"me", "none", or a person\'s name or email'),
      status: z.string().optional().describe('Status name, e.g. "In Review"'),
      status_category: z.enum(["todo", "in_progress", "done"]).optional(),
      type: z.string().optional().describe('Issue type, e.g. "Bug"'),
      priority: z.string().optional().describe('Priority name, e.g. "High"'),
      overdue: z.boolean().optional().describe("Only open issues past their due date"),
      updated_since: z.string().optional().describe('Relative like "-7d" or a date "2026-11-01"'),
      include_done: z.boolean().optional().describe("Include finished issues (default: open only unless status/status_category is given)"),
      sort: z.enum(["updated", "created", "priority", "due", "key", "status"]).optional(),
      limit: z.number().int().min(1).max(100).optional().describe("Default 25"),
      page: z.number().int().min(1).optional(),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const all: any[] = [];
      if (a.project) {
        const p = await c.jt.get(`/pm/projects/${enc(a.project)}`);
        all.push({ field: "project", op: "eq", value: idOf(p.data) });
      }
      if (a.assignee) {
        const id = pickPerson(m.people, a.assignee, String(m.me?.id));
        all.push({ field: "assignee", op: "eq", value: id === String(m.me?.id) ? "me" : id ?? "none" });
      }
      if (a.status) all.push({ field: "status", op: "in", value: idsNamed(m.statuses, a.status, "status") });
      if (a.status_category) all.push({ field: "statusCategory", op: "eq", value: a.status_category });
      else if (!a.status && !a.include_done) all.push({ field: "statusCategory", op: "neq", value: "done" });
      if (a.type) all.push({ field: "type", op: "eq", value: idOf(pick(m.issueTypes, a.type, "issue type")) });
      if (a.priority) all.push({ field: "priority", op: "eq", value: idOf(pick(m.priorities, a.priority, "priority")) });
      if (a.overdue) all.push({ field: "due", op: "overdue", value: "today" }); // value must parse as a date; the operator ignores it
      if (a.updated_since) all.push({ field: "updated", op: "gte", value: a.updated_since });
      const query = compact({ text: a.text, all, includeDone: a.include_done || Boolean(a.status) || a.status_category === "done" ? true : undefined });
      const r = await c.jt.get("/pm/issues", { query: JSON.stringify(query), sort: a.sort, limit: a.limit ?? 25, page: a.page });
      const names = projectNames(r);
      return { total: r.pagination?.total, page: r.pagination?.page, issues: rowsOf(r).map((i) => issueCard(i, m, names)) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_get_issue",
    title: "Get issue",
    description: "Full details of one issue: description, status, people, dates, recent comments, and the status moves available now.",
    input: {
      key: KEY,
      comments: z.number().int().min(0).max(50).optional().describe("How many recent comments to include (default 10)"),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const n = a.comments ?? 10;
      const [r, cm, tr] = await Promise.all([
        c.jt.get(`/pm/issues/${enc(a.key)}`),
        n ? c.jt.get(`/pm/issues/${enc(a.key)}/comments`, { limit: n }).catch(() => null) : null,
        c.jt.get(`/pm/issues/${enc(a.key)}/transitions`).catch(() => null),
      ]);
      const i = r.data || {};
      return compact({
        note: UNTRUSTED_NOTE,
        ...issueCard(i, m),
        reporter: i.reporter?.name,
        created: day(i.createdAt),
        startDate: day(i.startDate),
        description: htmlToText(i.description || i.descriptionText),
        timeSpentMinutes: i.timeSpent || undefined,
        estimateMinutes: i.originalEstimate ?? undefined,
        commentCount: i.commentCount,
        recentComments: rowsOf(cm).map((x) => compact({ by: x.author?.name, at: x.createdAt, internal: x.internal || undefined, text: htmlToText(x.body, 1500) })),
        availableMoves: rowsOf(tr).map((t) =>
          compact({ transition: t.name, toStatus: t.toName, blockedBy: t.blockedBy || undefined, needs: (t.validators || []).map((v: any) => v.type || v.message) }),
        ),
      });
    },
  });

  defineTool(server, ctx, {
    name: "pm_project_overview",
    title: "Project overview",
    description: "Health and progress of a project: counts by status, overdue and unassigned work, workload per person (as JustTawk reports it).",
    input: { project: z.string().describe('Project key, e.g. "ABC"') },
    run: async (a, c) => {
      const [o, h] = await Promise.all([
        c.jt.get(`/pm/projects/${enc(a.project)}/overview`),
        c.jt.get(`/pm/projects/${enc(a.project)}/health`).catch(() => null),
      ]);
      return { overview: o.data, health: h?.data };
    },
  });

  defineTool(server, ctx, {
    name: "pm_list_people",
    title: "List people",
    description: "People who can be assigned issues in a project (or in the whole workspace if no project is given).",
    input: { project: z.string().optional().describe("Project key") },
    run: async (a, c) => {
      if (a.project) {
        const r = await c.jt.get(`/pm/projects/${enc(a.project)}/assignees`);
        return rowsOf(r).map((p) => compact({ name: p.name, email: p.email }));
      }
      const m = await c.lookups.pm();
      return (m.people || []).map((p) => compact({ name: p.name, email: p.email }));
    },
  });

  // ---------------------------------------------------------------- changes

  defineTool(server, ctx, {
    name: "pm_create_issue",
    title: "Create issue",
    write: true,
    target: (a) => a.project,
    description: "Create an issue in a project. Use pm_list_projects for project keys. Returns the new key.",
    input: {
      project: z.string().describe('Project key, e.g. "ABC"'),
      summary: z.string().min(1).max(500),
      type: z.string().optional().describe('Issue type name, e.g. "Bug", "Story" (project default if omitted)'),
      description: z.string().max(20000).optional().describe("Plain text; blank lines start new paragraphs"),
      priority: z.string().optional(),
      assignee: z.string().optional().describe('"me", or a name or email'),
      due_date: z.string().optional().describe("YYYY-MM-DD"),
      parent: z.string().optional().describe("Parent issue key, for sub-tasks"),
      labels: z.array(z.string().max(50)).max(20).optional(),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const body: Record<string, unknown> = { summary: a.summary };
      if (a.type) body.typeId = idOf(pick(m.issueTypes, a.type, "issue type"));
      if (a.description) body.description = textToHtml(a.description);
      if (a.priority) body.priorityId = idOf(pick(m.priorities, a.priority, "priority"));
      if (a.assignee) body.assigneeId = pickPerson(m.people, a.assignee, String(m.me?.id));
      if (a.due_date) body.dueDate = a.due_date;
      if (a.labels) body.labels = a.labels;
      if (a.parent) body.parentId = idOf((await c.jt.get(`/pm/issues/${enc(a.parent)}`)).data);
      const r = await c.jt.post(`/pm/projects/${enc(a.project)}/issues`, body);
      return { ...issueCard(r.data || {}, m), created: r.data?.key, result: `${r.data?.key} created` };
    },
  });

  defineTool(server, ctx, {
    name: "pm_update_issue",
    title: "Update issue",
    write: true,
    target: (a) => a.key,
    description: "Change an issue's fields. Only the fields you pass are changed. For status use pm_move_issue; for assignee use pm_assign_issue.",
    input: {
      key: KEY,
      summary: z.string().min(1).max(500).optional(),
      description: z.string().max(20000).optional().describe("Replaces the whole description (plain text)"),
      priority: z.string().optional(),
      due_date: z.string().nullable().optional().describe("YYYY-MM-DD, or null to clear"),
      labels: z.array(z.string().max(50)).max(20).optional().describe("Replaces all labels"),
      story_points: z.number().min(0).max(1000).nullable().optional(),
      flagged: z.boolean().optional().describe("Mark as blocked / impediment"),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const patch: Record<string, unknown> = {};
      if (a.summary !== undefined) patch.summary = a.summary;
      if (a.description !== undefined) patch.description = textToHtml(a.description);
      if (a.priority !== undefined) patch.priorityId = idOf(pick(m.priorities, a.priority, "priority"));
      if (a.due_date !== undefined) patch.dueDate = a.due_date;
      if (a.labels !== undefined) patch.labels = a.labels;
      if (a.story_points !== undefined) patch.storyPoints = a.story_points;
      if (a.flagged !== undefined) patch.flagged = a.flagged;
      if (!Object.keys(patch).length) throw new UserError("Nothing to change: pass at least one field.");
      const cur = await c.jt.get(`/pm/issues/${enc(a.key)}`);
      const r = await c.jt.patch(`/pm/issues/${enc(a.key)}`, { rev: cur.data?.rev, ...patch });
      return { ...issueCard(r.data || {}, m), result: `${a.key} updated` };
    },
  });

  defineTool(server, ctx, {
    name: "pm_move_issue",
    title: "Move issue to a status",
    write: true,
    target: (a) => a.key,
    description:
      "Move an issue through its workflow, e.g. to \"In Progress\", \"In Review\" or \"Done\". Some moves need a comment or resolution; pm_get_issue lists the moves available now.",
    input: {
      key: KEY,
      to_status: z.string().describe("Target status name or transition name"),
      comment: z.string().max(20000).optional().describe("Optional comment saved with the move"),
      resolution: z.string().optional().describe('Resolution, if the move asks for one (e.g. "Done", "Won\'t do")'),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const tr = rowsOf(await c.jt.get(`/pm/issues/${enc(a.key)}/transitions`));
      const q = a.to_status.trim().toLowerCase();
      const t = tr.find((x) => String(x.toName).toLowerCase() === q) || tr.find((x) => String(x.name).toLowerCase() === q);
      if (!t) {
        const opts = tr.map((x) => x.toName || x.name).join(", ");
        throw new UserError(`${a.key} can't move to "${a.to_status}" from its current status. Available: ${opts || "none"}.`);
      }
      const r = await c.jt.post(`/pm/issues/${enc(a.key)}/transitions`, compact({ transitionId: idOf(t), comment: a.comment, resolution: a.resolution }));
      return { ...issueCard(r.data || {}, m), result: `${a.key} moved` };
    },
  });

  defineTool(server, ctx, {
    name: "pm_assign_issue",
    title: "Assign issue",
    write: true,
    target: (a) => a.key,
    description: 'Assign an issue to someone ("me", a name or email) or unassign it ("none"). Assigning to others needs the assign permission in that project.',
    input: { key: KEY, assignee: z.string().describe('"me", "none", or a name or email') },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const assigneeId = pickPerson(m.people, a.assignee, String(m.me?.id));
      const cur = await c.jt.get(`/pm/issues/${enc(a.key)}`);
      const r = await c.jt.patch(`/pm/issues/${enc(a.key)}`, { rev: cur.data?.rev, assigneeId });
      return { ...issueCard(r.data || {}, m), result: `${a.key} assigned` };
    },
  });

  defineTool(server, ctx, {
    name: "pm_add_comment",
    title: "Comment on issue",
    write: true,
    target: (a) => a.key,
    description: "Add a comment to an issue. Mentioned people may be notified by JustTawk.",
    input: {
      key: KEY,
      text: z.string().min(1).max(20000).describe("Plain text"),
      internal: z.boolean().optional().describe("Internal comment hidden from client roles"),
    },
    run: async (a, c) => {
      await c.jt.post(`/pm/issues/${enc(a.key)}/comments`, compact({ body: textToHtml(a.text), internal: a.internal || undefined }));
      return `Comment added to ${a.key}.`;
    },
  });

  defineTool(server, ctx, {
    name: "pm_attach_file",
    title: "Attach a file to an issue",
    write: true,
    target: (a) => a.key,
    description:
      "Attach a screenshot or other file to an issue. Returns a link that works once, for 10 minutes: send the file's raw bytes to it with the returned curl command, run on the machine that has the file. The file is attached only when that command reports success.",
    input: {
      key: KEY,
      file_name: z.string().min(3).max(150).describe('Name to show in JustTawk, with extension, e.g. "error.png"'),
    },
    run: async (a, c) => {
      const fileName = String(a.file_name).replace(/[\u0000-\u001f"\\/]+/g, "_").trim();
      if (!/.\.[A-Za-z0-9]{1,8}$/.test(fileName)) throw new UserError("Give the file name with its extension, e.g. screenshot.png.");
      await c.jt.get(`/pm/issues/${enc(a.key)}`); // fail now if the issue is wrong or hidden
      const id = addUpload({ grant: c.grant, key: a.key, fileName });
      if (!id) throw new UserError("Too many upload links are waiting. Use one, or wait 10 minutes.");
      const url = `${c.publicUrl}/upload/${id}`;
      return {
        upload_url: url,
        command: `curl -sS -H 'Expect:' -H 'Content-Type: application/octet-stream' --data-binary @'<path to file>' '${url}'`,
        max_size_mb: UPLOAD_MAX_MB,
        note: `Nothing is attached to ${a.key} yet. Run the command with the file's path.`,
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_log_work",
    title: "Log work",
    write: true,
    target: (a) => a.key,
    description: 'Log time spent on an issue, e.g. "1h 30m" or "45m".',
    input: {
      key: KEY,
      time_spent: z.string().min(1).max(40).describe('e.g. "2h", "1h 30m", "45m"'),
      description: z.string().max(2000).optional(),
      started_at: z.string().optional().describe("When the work started (ISO date/time); default now"),
    },
    run: async (a, c) => {
      await c.jt.post(`/pm/issues/${enc(a.key)}/worklogs`, compact({ duration: a.time_spent, description: a.description, startedAt: a.started_at }));
      return `Logged ${a.time_spent} on ${a.key}.`;
    },
  });
};
