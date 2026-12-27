// 0.6: create a new board: a private Kanban project with its own columns.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { JtError } from "../jt/client.js";
import { type Ctx, UserError, clearLookupCache, defineTool, idOf, rowsOf } from "./common.js";

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** "Launch Plan" → LP, "Live" → LIVE; adds a number until the key is free. */
export const projectKey = (name: string, taken: string[]) => {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  let base = (words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "")).replace(/^\d+/, "").slice(0, 6);
  if (base.length < 2) base = `B${base}`.padEnd(2, "D");
  let key = base;
  for (let i = 2; taken.includes(key); i += 1) key = `${base}${i}`;
  return key;
};

export const registerPmBoardTools = (server: McpServer, ctx: Ctx) => {
  defineTool(server, ctx, {
    name: "pm_create_board",
    title: "Create board",
    description:
      "Creates a new board: a new private Kanban project with exactly the columns given, in order. Column names that are new become workspace statuses. One column counts as finished work (the last one unless done_column says otherwise). Confirm the name and columns with the person first.",
    input: {
      name: z.string().trim().min(2).max(100).describe('Board name, e.g. "Launch Plan"'),
      columns: z.array(z.string().trim().min(1).max(40)).min(2).max(12).describe("Column names, left to right"),
      done_column: z.string().trim().max(40).optional().describe("Which column means finished (default: the last)"),
      key: z.string().regex(/^[A-Za-z][A-Za-z0-9]{1,9}$/).optional().describe("Project key for card numbers (default: from the name)"),
      description: z.string().max(2000).optional(),
    },
    write: true,
    target: (a) => a.name,
    run: async (a, c) => {
      const columns: string[] = a.columns.map((x: string) => x.trim());
      if (new Set(columns.map(norm)).size !== columns.length) throw new UserError("Column names must be different from each other.");
      const doneAt = a.done_column ? columns.findIndex((x) => norm(x) === norm(a.done_column)) : columns.length - 1;
      if (doneAt < 0) throw new UserError(`done_column "${a.done_column}" is not one of the columns.`);

      const projects = rowsOf(await c.jt.get("/pm/projects", { archived: true }));
      if (projects.some((p) => norm(p.name) === norm(a.name))) throw new UserError(`A board called "${a.name}" already exists.`);
      const taken = projects.map((p) => String(p.key).toUpperCase());
      const key = a.key ? a.key.toUpperCase() : projectKey(a.name, taken);
      if (taken.includes(key)) throw new UserError(`Key ${key} is already used; give another.`);

      const template = rowsOf(await c.jt.get("/pm/config/templates")).find((t) => t.key === "kanban");
      if (!template) throw new UserError("This workspace has no Kanban template.");

      // every check before the first write
      const statuses = rowsOf(await c.jt.get("/pm/config/statuses"));
      const found = columns.map((name) => statuses.find((s) => norm(s.name) === norm(name)));
      if (found[doneAt] && found[doneAt].category !== "done") {
        throw new UserError(`The status "${columns[doneAt]}" already exists and does not count as finished. Pick another done_column or rename the column.`);
      }

      const finished = columns.filter((_, i) => i !== doneAt && found[i]?.category === "done");
      if (finished.length) {
        throw new UserError(`These names are already finished statuses, so cards there would count as done: ${finished.join(", ")}. Rename them.`);
      }

      const statusIds: string[] = [];
      for (const [i, name] of columns.entries()) {
        const category = i === doneAt ? "done" : i === 0 ? "todo" : "in_progress";
        const color = category === "done" ? "#12B76A" : category === "todo" ? "#98A2B3" : "#2E90FA";
        const status = found[i] ?? (await c.jt.post("/pm/config/statuses", { name, category, color })).data;
        statusIds.push(idOf(status));
      }

      const project = (await c.jt.post("/pm/projects", { name: a.name, key, templateId: idOf(template), visibility: "private", description: a.description })).data;
      clearLookupCache();
      try {
        const full = (await c.jt.get(`/pm/projects/${key}`)).data;
        const board = (full.boards || []).find((b: any) => b.isDefault) ?? full.boards?.[0];
        if (!board || !full.workflowId) throw new JtError(502, "JustTawk did not return the new board.");
        await c.jt.put(`/pm/workflows/${full.workflowId}`, {
          statusIds,
          initialStatusId: statusIds[0],
          transitions: columns.map((name, i) => ({ name, from: [], to: statusIds[i], permission: "issue.transition" })),
        });
        await c.jt.patch(`/pm/boards/${idOf(board)}`, {
          name: a.name,
          columns: columns.map((name, i) => ({ name, statusIds: [statusIds[i]] })),
          backlogEnabled: false,
          hideDoneAfterDays: 0,
        });
      } catch (e) {
        if (!(e instanceof JtError)) throw e;
        throw new UserError(`${a.name} (${key}) was created but its columns were not set: ${e.message} Do not create it again; fix its columns in JustTawk.`);
      }
      return { created: a.name, key, columns, finished_column: columns[doneAt], visibility: project?.visibility ?? "private", link: `/projects/${key}` };
    },
  });
};
