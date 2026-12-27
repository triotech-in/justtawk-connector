// Helpdesk (support tickets). Replies go out to the customer by email/channel,
// so that tool is marked as reaching outside the company and needs an explicit flag.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type Ctx, type HdMeta, UNTRUSTED_NOTE, UserError, compact, defineTool, htmlToText, idOf, nameOf, pick, rowsOf, textToHtml } from "./common.js";

const TICKET = z.string().min(3).max(60).describe("Ticket key (as shown in lists) or id");
const VIEWS = ["mine", "unassigned", "open", "new", "pending", "in_progress", "waiting_customer", "overdue", "escalated", "resolved", "closed", "all"] as const;

const card = (t: any, m: HdMeta) =>
  compact({
    id: String(t._id ?? t.id ?? ""),
    key: t.key,
    subject: t.subject,
    status: nameOf(m.statuses, t.statusId) ?? t.statusType,
    priority: nameOf(m.priorities, t.priorityId),
    customer: t.requester?.name || t.requester?.email,
    assignee: t.assignee?.name ?? "Unassigned",
    channel: t.channel,
    escalated: t.escalated || undefined,
    resolutionDue: t.sla?.resolutionDueAt,
    updated: t.updatedAt,
  });

/** Ticket key or id → id. */
const ticketId = async (c: Ctx, ref: string): Promise<string> => {
  if (/^[a-f0-9]{24}$/i.test(ref)) return ref;
  const r = await c.jt.get("/helpdesk/tickets", { q: ref, limit: 10 });
  const hit = rowsOf(r).find((t) => String(t.key).toLowerCase() === ref.trim().toLowerCase());
  if (!hit) throw new UserError(`No ticket "${ref}" that you can see.`);
  return String(hit._id ?? hit.id);
};

export const registerHelpdeskTools = (server: McpServer, ctx: Ctx) => {
  defineTool(server, ctx, {
    name: "hd_list_tickets",
    title: "List support tickets",
    description: 'Support tickets the person can see. Views: "mine" (my open tickets), "unassigned", "open", "overdue" (SLA breached), "escalated", "pending", "resolved", "closed", "all".',
    input: {
      view: z.enum(VIEWS).optional().describe('Default "mine"'),
      search: z.string().max(200).optional().describe("Words in subject, key or customer"),
      sort: z.enum(["updated", "created", "priority", "due"]).optional(),
      limit: z.number().int().min(1).max(100).optional().describe("Default 25"),
      page: z.number().int().min(1).optional(),
    },
    run: async (a, c) => {
      const m = await c.lookups.helpdesk();
      const r = await c.jt.get("/helpdesk/tickets", { view: a.view || "mine", q: a.search, sort: a.sort, limit: a.limit ?? 25, page: a.page });
      return { total: r.pagination?.total ?? r.total, tickets: rowsOf(r).map((t) => card(t, m)) };
    },
  });

  defineTool(server, ctx, {
    name: "hd_get_ticket",
    title: "Get support ticket",
    description: "One ticket with its conversation (customer messages, replies and internal notes).",
    input: { ticket: TICKET, messages: z.number().int().min(0).max(50).optional().describe("How many recent messages (default 15)") },
    run: async (a, c) => {
      const m = await c.lookups.helpdesk();
      const id = await ticketId(c, a.ticket);
      const n = a.messages ?? 15;
      const [r, msgs] = await Promise.all([
        c.jt.get(`/helpdesk/tickets/${id}`),
        n ? c.jt.get(`/helpdesk/tickets/${id}/messages`, { limit: n }).catch(() => null) : null,
      ]);
      const t = r.data?.ticket ?? r.data ?? {};
      return {
        note: UNTRUSTED_NOTE,
        ...card(t, m),
        customerEmail: t.requester?.email,
        created: t.createdAt,
        tags: t.tags,
        messages: rowsOf(msgs).map((x) =>
          compact({
            at: x.createdAt,
            from: x.author?.name || x.from?.name || x.from?.email || x.direction,
            kind: x.internal || x.type === "note" ? "internal note" : x.direction === "outbound" ? "reply" : x.type || x.direction,
            text: htmlToText(x.text || x.html || x.content || x.body, 2000),
          }),
        ),
      };
    },
  });

  // ---------------------------------------------------------------- changes

  defineTool(server, ctx, {
    name: "hd_add_note",
    title: "Add internal note",
    write: true,
    target: (a) => a.ticket,
    description: "Add an internal note to a ticket. Only staff see it; the customer is not emailed.",
    input: { ticket: TICKET, text: z.string().min(1).max(20000) },
    run: async (a, c) => {
      const id = await ticketId(c, a.ticket);
      await c.jt.post(`/helpdesk/tickets/${id}/notes`, { content: textToHtml(a.text) });
      return `Internal note added to ${a.ticket}.`;
    },
  });

  defineTool(server, ctx, {
    name: "hd_reply_to_customer",
    title: "Reply to customer",
    write: true,
    external: true,
    target: (a) => a.ticket,
    description:
      "Send a reply to the customer on a ticket (it is emailed / sent on the ticket's channel). Show the person the exact text and get their OK first, then call with send_to_customer=true.",
    input: {
      ticket: TICKET,
      text: z.string().min(1).max(20000).describe("The message the customer will receive"),
      send_to_customer: z.literal(true).describe("Must be true: confirms the person approved sending this text to the customer"),
      set_status: z.string().optional().describe('Optionally change status at the same time, e.g. "Pending"'),
    },
    run: async (a, c) => {
      const m = await c.lookups.helpdesk();
      const id = await ticketId(c, a.ticket);
      const statusId = a.set_status ? idOf(pick(m.statuses, a.set_status, "ticket status")) : undefined;
      await c.jt.post(`/helpdesk/tickets/${id}/reply`, compact({ content: a.text, html: textToHtml(a.text), statusId }));
      return `Reply sent to the customer on ${a.ticket}.`;
    },
  });

  defineTool(server, ctx, {
    name: "hd_set_status",
    title: "Change ticket status",
    write: true,
    target: (a) => a.ticket,
    description: 'Change a ticket\'s status, e.g. "Open", "Pending", "Resolved". The customer may get JustTawk\'s automatic status email.',
    input: {
      ticket: TICKET,
      status: z.string().describe("Status name"),
      reason: z.string().max(1000).optional(),
    },
    run: async (a, c) => {
      const m = await c.lookups.helpdesk();
      const id = await ticketId(c, a.ticket);
      const s = pick(m.statuses, a.status, "ticket status");
      await c.jt.post(`/helpdesk/tickets/${id}/status`, compact({ statusId: idOf(s), reason: a.reason }));
      return `${a.ticket} is now ${s.name}.`;
    },
  });

  defineTool(server, ctx, {
    name: "hd_assign_ticket",
    title: "Assign ticket",
    write: true,
    target: (a) => a.ticket,
    description: 'Assign a ticket to an agent ("me", a name or email) or to nobody ("none").',
    input: { ticket: TICKET, assignee: z.string() },
    run: async (a, c) => {
      const m = await c.lookups.helpdesk();
      const id = await ticketId(c, a.ticket);
      const q = a.assignee.trim().toLowerCase();
      let assigneeId: string | null;
      if (q === "me") assigneeId = String(m.me?.id);
      else if (q === "none" || q === "unassigned") assigneeId = null;
      else {
        const byEmail = (m.agents || []).find((x) => String(x.email).toLowerCase() === q);
        const agent = byEmail || pick(m.agents, a.assignee, "agent");
        assigneeId = String((agent as any).memberId ?? idOf(agent));
      }
      await c.jt.post(`/helpdesk/tickets/${id}/assign`, { assigneeId });
      return assigneeId ? `${a.ticket} assigned.` : `${a.ticket} unassigned.`;
    },
  });
};
