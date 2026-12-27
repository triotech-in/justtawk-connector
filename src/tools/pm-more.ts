// 0.2 project tools: daily summary, board view, sprints, sub-tasks, links, watching.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Ctx, type Named, type PmMeta, UserError, compact, day, defineTool, idOf, nameOf, pick, pickPerson, rowsOf, textToHtml } from "./common.js";
import { issueCard } from "./pm.js";

const KEY = z.string().min(2).max(40).describe('Issue key, e.g. "ABC-123"');
const enc = encodeURIComponent;
const isOid = (v: unknown) => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v);

/** Readable value for an activity "from"/"to" (status ids become names). */
const show = (v: unknown, m: PmMeta): unknown => {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "string") {
    const named = nameOf(m.statuses, v) ?? nameOf(m.priorities, v) ?? nameOf(m.issueTypes, v) ?? nameOf(m.people as Named[], v);
    if (named) return named;
    if (isOid(v)) return "(id)";
  }
  if (typeof v === "object") {
    const o = v as any;
    return o.name ?? o.key ?? o.type ?? JSON.stringify(o).slice(0, 120);
  }
  return String(v).slice(0, 200);
};

const since = (input?: string): Date => {
  if (!input) return new Date(Date.now() - 24 * 3600 * 1000);
  const rel = /^-?(\d+)\s*([hd])$/i.exec(input.trim());
  if (rel) return new Date(Date.now() - Number(rel[1]) * (rel[2].toLowerCase() === "d" ? 86400000 : 3600000));
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) throw new UserError(`"${input}" is not a date. Use e.g. "24h", "3d" or "2026-11-05".`);
  return d;
};

export const registerPmMoreTools = (server: McpServer, ctx: Ctx) => {
  defineTool(server, ctx, {
    name: "pm_daily_summary",
    title: "What changed",
    description:
      'What changed in projects since a time (default: last 24 hours): issues created, moved, assigned, commented, by whom. Good for stand-ups and "what happened while I was away". Changes made through this connector are marked viaConnector.',
    input: {
      project: z.string().optional().describe("Project key; all projects I can see if omitted (max 10)"),
      since: z.string().optional().describe('"24h" (default), "3d", or a date like "2026-11-05"'),
      person: z.string().optional().describe('Only changes by this person ("me", name or email)'),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const from = since(a.since);
      let keys: string[];
      if (a.project) keys = [a.project];
      else keys = rowsOf(await c.jt.get("/pm/projects")).filter((p) => !p.archivedAt).map((p) => p.key).slice(0, 10);
      const user = a.person ? pickPerson(m.people, a.person, String(m.me?.id)) ?? undefined : undefined;
      const per = await Promise.all(
        keys.map(async (k) => {
          const r = await c.jt.get(`/pm/projects/${enc(k)}/activity`, { from: from.toISOString(), limit: 200, user });
          return rowsOf(r).map((x) => ({ ...x, projectKey: k }));
        }),
      );
      const rows = per.flat();
      const byIssue = new Map<string, any[]>();
      for (const x of rows) {
        const k = x.issueKey || `${x.projectKey} (${x.entity})`;
        if (!byIssue.has(k)) byIssue.set(k, []);
        byIssue.get(k)!.push(x);
      }
      const people = new Map<string, number>();
      const actions = new Map<string, number>();
      for (const x of rows) {
        people.set(x.actor?.name || "System", (people.get(x.actor?.name || "System") || 0) + 1);
        actions.set(x.action, (actions.get(x.action) || 0) + 1);
      }
      return {
        since: from.toISOString(),
        projects: keys,
        totalChanges: rows.length,
        truncated: per.some((p) => p.length >= 200) || undefined,
        byPerson: Object.fromEntries([...people].sort((x, y) => y[1] - x[1])),
        byAction: Object.fromEntries([...actions].sort((x, y) => y[1] - x[1])),
        issues: [...byIssue].slice(0, 60).map(([key, list]) => ({
          key,
          changes: list.slice(0, 12).map((x) =>
            compact({
              at: x.createdAt,
              by: x.actor?.name,
              action: x.action,
              field: x.field || undefined,
              from: show(x.from, m),
              to: show(x.to, m),
              viaConnector: x.meta?.via ? true : undefined,
            }),
          ),
        })),
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_board",
    title: "Board view",
    description: "A project's board as the team sees it: each column with its count, WIP limit (and whether it's over), and the top cards. Flagged cards are marked.",
    input: {
      project: z.string().describe('Project key, e.g. "ABC"'),
      board: z.string().optional().describe("Board name, if the project has several (default: first)"),
      per_column: z.number().int().min(0).max(30).optional().describe("Cards to show per column (default 8)"),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const boards = rowsOf(await c.jt.get(`/pm/projects/${enc(a.project)}/boards`));
      if (!boards.length) throw new UserError(`${a.project} has no boards you can see.`);
      const b = a.board ? pick(boards, a.board, "board") : boards[0];
      const r = await c.jt.get(`/pm/boards/${idOf(b)}/issues`, { limit: a.per_column ?? 8 });
      const d = r.data || {};
      return {
        board: compact({ name: b.name, type: (b as any).type, sprint: d.sprint?.name }),
        otherBoards: boards.length > 1 ? boards.map((x) => x.name) : undefined,
        columns: (d.columns || []).map((col: any) =>
          compact({
            column: col.name,
            total: col.total,
            wipLimit: col.wipLimit || undefined,
            overWip: col.overWip || undefined,
            cards: (col.issues || []).map((i: any) => compact({ ...issueCard(i, m), statusCategory: undefined })),
          }),
        ),
        notOnBoard: d.unmapped || undefined,
      };
    },
  });

  defineTool(server, ctx, {
    name: "pm_sprints",
    title: "Sprints",
    description: "Active sprints with progress (all my projects, or one project), or every sprint of a project with status=all.",
    input: {
      project: z.string().optional().describe("Project key"),
      status: z.enum(["active", "future", "closed", "all"]).optional().describe('Default "active"'),
    },
    run: async (a, c) => {
      const status = a.status || "active";
      if (status === "active") {
        const rows = rowsOf(await c.jt.get("/pm/sprints/active")).filter((s) => !a.project || String(s.project?.key).toLowerCase() === a.project.toLowerCase());
        return rows.map((s) =>
          compact({ sprint: s.name, project: s.project?.key, goal: s.goal, starts: day(s.startDate), ends: day(s.endDate), progress: s.totals }),
        );
      }
      if (!a.project) throw new UserError("Give a project key to list non-active sprints.");
      const rows = rowsOf(await c.jt.get(`/pm/projects/${enc(a.project)}/sprints`, { status: status === "all" ? undefined : status }));
      return rows.map((s) => compact({ id: idOf(s), sprint: s.name, status: s.status, goal: s.goal, starts: day(s.startDate), ends: day(s.endDate) }));
    },
  });

  // ---------------------------------------------------------------- changes

  defineTool(server, ctx, {
    name: "pm_sprint_issues",
    title: "Add/remove sprint issues",
    write: true,
    target: (a) => a.sprint,
    description: "Add issues to a sprint or take them out (back to the backlog). Needs sprint update permission.",
    input: {
      project: z.string().describe("Project key"),
      sprint: z.string().describe("Sprint name or id"),
      add: z.array(KEY).max(50).optional(),
      remove: z.array(KEY).max(50).optional(),
    },
    run: async (a, c) => {
      if (!a.add?.length && !a.remove?.length) throw new UserError("Nothing to do: pass add and/or remove.");
      const sprints = rowsOf(await c.jt.get(`/pm/projects/${enc(a.project)}/sprints`));
      const s = pick(sprints, a.sprint, "sprint");
      const idFor = async (key: string) => idOf((await c.jt.get(`/pm/issues/${enc(key)}`)).data);
      const add = await Promise.all((a.add || []).map(idFor));
      const remove = await Promise.all((a.remove || []).map(idFor));
      const r = await c.jt.post(`/pm/sprints/${idOf(s)}/issues`, { add, remove });
      const keyOf = new Map<string, string>([...add.map((id, i) => [id, a.add[i]] as [string, string]), ...remove.map((id, i) => [id, a.remove[i]] as [string, string])]);
      return { sprint: s.name, results: rowsOf(r).map((x) => compact({ issue: keyOf.get(String(x.id)) ?? x.id, ok: x.ok, error: x.error })) };
    },
  });

  defineTool(server, ctx, {
    name: "pm_create_subtask",
    title: "Create sub-task",
    write: true,
    target: (a) => a.parent,
    description: "Create a sub-task under an issue (same project). Use it to break work down.",
    input: {
      parent: KEY.describe("Parent issue key"),
      summary: z.string().min(1).max(500),
      description: z.string().max(20000).optional(),
      assignee: z.string().optional().describe('"me", or a name or email'),
      due_date: z.string().optional().describe("YYYY-MM-DD"),
    },
    run: async (a, c) => {
      const m = await c.lookups.pm();
      const parent = (await c.jt.get(`/pm/issues/${enc(a.parent)}`)).data || {};
      const project = String(parent.key || a.parent).split("-")[0];
      const sub = (m.issueTypes || []).find((t: any) => t.level === 2 || /sub.?task/i.test(`${t.key} ${t.name}`));
      const body: Record<string, unknown> = { summary: a.summary, parentId: idOf(parent) };
      if (sub) body.typeId = idOf(sub);
      if (a.description) body.description = textToHtml(a.description);
      if (a.assignee) body.assigneeId = pickPerson(m.people, a.assignee, String(m.me?.id));
      if (a.due_date) body.dueDate = a.due_date;
      const r = await c.jt.post(`/pm/projects/${enc(project)}/issues`, body);
      return { ...issueCard(r.data || {}, m), parent: parent.key, created: r.data?.key, result: `${r.data?.key} created under ${parent.key}` };
    },
  });

  defineTool(server, ctx, {
    name: "pm_link_issues",
    title: "Link issues",
    write: true,
    target: (a) => a.key,
    description: 'Link two issues, e.g. ABC-10 "blocks" ABC-12, or ABC-12 "is blocked by" ABC-10. Use the wording of the link types in JustTawk (blocks, relates to, duplicates, ...).',
    input: {
      key: KEY,
      link: z.string().describe('Link wording, e.g. "blocks", "is blocked by", "relates to"'),
      other: KEY.describe("The other issue's key"),
    },
    run: async (a, c) => {
      const m = (await c.lookups.pm()) as PmMeta & { linkTypes?: any[] };
      const types = m.linkTypes || [];
      const q = a.link.trim().toLowerCase();
      let direction = "outward";
      let lt = types.find((t) => String(t.outward).toLowerCase() === q || String(t.name).toLowerCase() === q);
      if (!lt) {
        lt = types.find((t) => String(t.inward).toLowerCase() === q);
        if (lt) direction = "inward";
      }
      if (!lt) throw new UserError(`Unknown link "${a.link}". Options: ${types.flatMap((t) => [t.outward, t.inward]).filter(Boolean).join(", ")}.`);
      await c.jt.post(`/pm/issues/${enc(a.key)}/links`, { linkTypeId: idOf(lt), targetKey: a.other, direction });
      return `${a.key} ${direction === "outward" ? lt.outward : lt.inward} ${a.other}.`;
    },
  });

  defineTool(server, ctx, {
    name: "pm_watch_issue",
    title: "Watch issue",
    write: true,
    target: (a) => a.key,
    description: "Start or stop watching an issue (watchers get JustTawk notifications about it).",
    input: { key: KEY, watch: z.boolean().describe("true to watch, false to stop") },
    run: async (a, c) => {
      if (a.watch) await c.jt.post(`/pm/issues/${enc(a.key)}/watch`);
      else await c.jt.delete(`/pm/issues/${enc(a.key)}/watch`);
      return a.watch ? `Watching ${a.key}.` : `Stopped watching ${a.key}.`;
    },
  });
};
