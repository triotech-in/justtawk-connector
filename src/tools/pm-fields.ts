// 0.7: custom fields on a board, and a bulk card import.
// Cards are sent to a one-time link as JSON, so large lists never pass through a tool call.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type JtClient, JtError } from "../jt/client.js";
import { addUpload } from "../uploads.js";
import { type Ctx, UserError, clearLookupCache, compact, defineTool, idOf, rowsOf, textToHtml } from "./common.js";

const enc = encodeURIComponent;
const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();
const TYPES = ["text", "textarea", "number", "decimal", "dropdown", "checkbox", "date", "url"] as const;
export const IMPORT_MAX = 200;

export const fieldKey = (projectKey: string, label: string) =>
  `${projectKey}_${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 41);

/** Fields limited to exactly this project (workspace-wide fields are left alone). */
const fieldsOf = async (jt: JtClient, projectId: string) =>
  rowsOf(await jt.get("/pm/config/custom-fields")).filter((f) => f.isActive !== false && (f.projectIds || []).map(String).includes(projectId));

const cardsSchema = z.object({
  cards: z
    .array(
      z.object({
        summary: z.string().trim().min(1).max(500),
        column: z.string().trim().min(1).max(40),
        description: z.string().max(20000).optional(),
        labels: z.array(z.string().max(50)).max(20).optional(),
        fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
      }),
    )
    .min(1)
    .max(IMPORT_MAX),
  update_existing: z.boolean().optional(),
});

/**
 * Creates the cards in order and reads each one back. Everything is checked
 * before the first write. A card whose summary already exists is skipped, or
 * with update_existing has the given fields set and labels added (never moved).
 */
export const importCards = async (jt: JtClient, projectKey: string, payload: unknown) => {
  const parsed = cardsSchema.safeParse(payload);
  if (!parsed.success) {
    const at = parsed.error.issues[0];
    throw new JtError(400, `Invalid cards file at ${at?.path.join(".")}: ${at?.message}`);
  }
  const { cards, update_existing: update } = parsed.data;
  const project = (await jt.get(`/pm/projects/${enc(projectKey)}`)).data;
  const projectId = idOf(project);
  const defs = await fieldsOf(jt, projectId);
  const statuses = rowsOf(await jt.get("/pm/config/statuses"));
  const board = (project.boards || []).find((b: any) => b.isDefault) ?? project.boards?.[0];
  const columns: any[] = board?.columns || [];

  const problems: string[] = [];
  const ready = cards.map((card, i) => {
    const column = columns.find((c) => norm(c.name) === norm(card.column));
    if (!column) problems.push(`card ${i + 1}: no column "${card.column}"`);
    const customFields: Record<string, unknown> = {};
    for (const [label, value] of Object.entries(card.fields || {})) {
      const def = defs.find((d) => norm(d.label) === norm(label));
      if (!def) problems.push(`card ${i + 1}: no field "${label}"`);
      else if (def.type === "dropdown" && value !== "" && !def.options.includes(String(value))) problems.push(`card ${i + 1}: "${value}" is not an option of ${label}`);
      else customFields[def.key] = value;
    }
    return { card, statusId: String(column?.statusIds?.[0] ?? ""), customFields };
  });
  if (problems.length) throw new JtError(400, `Nothing was created. ${problems.slice(0, 15).join("; ")}`);

  const existing = new Map<string, string>(); // summary → key
  for (let page = 1; page <= 20; page += 1) {
    const query = JSON.stringify({ all: [{ field: "project", op: "eq", value: projectId }], includeDone: true });
    const rows = rowsOf(await jt.get("/pm/issues", { query, limit: 100, page }));
    rows.forEach((r) => existing.set(norm(r.summary), r.key));
    if (rows.length < 100) break;
  }

  const results: Record<string, unknown>[] = [];
  for (const { card, statusId, customFields } of ready) {
    const found = existing.get(norm(card.summary));
    if (found !== undefined && !update) {
      results.push({ summary: card.summary, skipped: "already on the board" });
      continue;
    }
    let key: string | undefined = found;
    try {
      if (!key) key = (
        await jt.post(`/pm/projects/${enc(projectKey)}/issues`, compact({
          summary: card.summary,
          description: card.description ? textToHtml(card.description) : undefined,
          labels: card.labels,
          customFields,
        }))
      ).data?.key;
      let now = (await jt.get(`/pm/issues/${enc(key!)}`)).data;
      if (found) {
        const labels = card.labels ? [...new Set([...(now.labels || []), ...card.labels])] : undefined;
        await jt.patch(`/pm/issues/${enc(found)}`, compact({ rev: now.rev, customFields, labels }));
        now = (await jt.get(`/pm/issues/${enc(found)}`)).data;
      } else if (String(now.statusId) !== statusId) {
        const move = rowsOf(await jt.get(`/pm/issues/${enc(key!)}/transitions`)).find((t) => String(t.to ?? t.toStatusId) === statusId || norm(t.toName) === norm(card.column));
        if (!move) throw new JtError(409, `no move to "${card.column}"`);
        now = (await jt.post(`/pm/issues/${enc(key!)}/transitions`, { transitionId: idOf(move) })).data;
      }
      existing.set(norm(card.summary), key!);
      results.push({
        key,
        summary: now.summary,
        updated: found ? true : undefined,
        labels: now.labels?.length ? now.labels : undefined,
        column: statuses.find((s) => idOf(s) === String(now.statusId))?.name,
        fields: Object.fromEntries(defs.filter((d) => now.customFields?.[d.key] !== undefined).map((d) => [d.label, now.customFields[d.key]])),
      });
    } catch (e) {
      if (!(e instanceof JtError)) throw e;
      // stop at the first failure; running the same file again continues from here
      results.push({ summary: card.summary, key, failed: e.message });
      break;
    }
  }
  return { project: projectKey, sent: cards.length, results };
};

export const registerPmFieldTools = (server: McpServer, ctx: Ctx) => {
  defineTool(server, ctx, {
    name: "pm_add_board_fields",
    title: "Add fields to a board",
    write: true,
    target: (a) => a.project,
    description:
      "Adds custom fields to one board (project) only; existing fields with the same label are kept as they are. Optionally shows up to 5 of them on the cards. Confirm the fields with the person first.",
    input: {
      project: z.string().describe('Project key, e.g. "AC"'),
      fields: z
        .array(z.object({ label: z.string().trim().min(1).max(60), type: z.enum(TYPES), options: z.array(z.string().trim().min(1).max(100)).max(100).optional() }))
        .min(1)
        .max(30),
      show_on_cards: z.array(z.string()).max(5).optional().describe("Field labels to show on each card"),
    },
    run: async (a, c) => {
      const project = (await c.jt.get(`/pm/projects/${enc(a.project)}`)).data;
      const projectId = idOf(project);
      const have = await fieldsOf(c.jt, projectId);
      const keys = new Map<string, string>(have.map((f) => [norm(f.label), f.key]));
      for (const f of a.fields) if (f.type === "dropdown" && !f.options?.length) throw new UserError(`${f.label} needs options.`);
      const added: string[] = [];
      let order = have.length;
      for (const f of a.fields) {
        if (keys.has(norm(f.label))) continue;
        const key = fieldKey(a.project, f.label);
        await c.jt.post("/pm/config/custom-fields", compact({ key, label: f.label, type: f.type, options: f.options, projectIds: [projectId], required: false, order: order++ }));
        keys.set(norm(f.label), key);
        added.push(f.label);
      }
      clearLookupCache();
      if (a.show_on_cards) {
        const board = (project.boards || []).find((b: any) => b.isDefault) ?? project.boards?.[0];
        const customFieldKeys = a.show_on_cards.map((label: string) => {
          const key = keys.get(norm(label));
          if (!key) throw new UserError(`Fields added, but there is no field "${label}" to show on cards.`);
          return key;
        });
        await c.jt.patch(`/pm/boards/${idOf(board)}`, { cardLayout: { colorBy: board.cardLayout?.colorBy || "none", customFieldKeys } });
      }
      return { project: a.project, added, shown_on_cards: a.show_on_cards };
    },
  });

  defineTool(server, ctx, {
    name: "pm_import_cards",
    title: "Import cards",
    write: true,
    target: (a) => a.project,
    description:
      'Bulk-adds cards to a board from a JSON file. Returns a link that works once, for 10 minutes: POST {"cards":[{"summary","column","description"?,"labels"?,"fields"?:{"Field label":value}}]} to it. The answer lists each card as read back from JustTawk. Cards whose summary is already on the board are skipped, unless the file has "update_existing": true, which sets the given fields and adds labels on them without moving them.',
    input: { project: z.string().describe('Project key, e.g. "AC"') },
    run: async (a, c) => {
      await c.jt.get(`/pm/projects/${enc(a.project)}`);
      const id = addUpload({ grant: c.grant, key: a.project, fileName: "cards.json", kind: "cards" });
      if (!id) throw new UserError("Too many upload links are waiting. Use one, or wait 10 minutes.");
      const url = `${c.publicUrl}/upload/${id}`;
      return {
        upload_url: url,
        command: `curl -sS -H 'Expect:' -H 'Content-Type: application/json' --data-binary @'<cards.json>' '${url}'`,
        max_cards: IMPORT_MAX,
        note: "No cards are created until the command runs.",
      };
    },
  });
};
