// One-time upload links. Claude cannot put a file's bytes into a tool call, and
// this server cannot read the person's disk, so the tool hands out a link and
// the file is sent to it directly. Links live in memory only.
import { randomBytes } from "node:crypto";
import type { Grant } from "./jt/login.js";

export const UPLOAD_MAX_MB = 25;
export const UPLOAD_TTL_MS = 10 * 60 * 1000;
const PER_PERSON = 20;
const TOTAL = 500;

export type Upload = { grant: Grant; key: string; fileName: string; kind?: "cards"; expires: number };

const pending = new Map<string, Upload>();

const sweep = () => {
  for (const [id, u] of pending) if (u.expires <= Date.now()) pending.delete(id);
};

/** Returns the new link's id, or null when too many links are already waiting. */
export const addUpload = (u: Omit<Upload, "expires">): string | null => {
  sweep();
  const mine = [...pending.values()].filter((p) => p.grant.person.id === u.grant.person.id).length;
  if (mine >= PER_PERSON || pending.size >= TOTAL) return null;
  const id = randomBytes(24).toString("base64url");
  pending.set(id, { ...u, expires: Date.now() + UPLOAD_TTL_MS });
  return id;
};

/** Hands the upload over once; the link is dead afterwards, whatever happens next. */
export const takeUpload = (id: string): Upload | null => {
  sweep();
  const u = pending.get(id) ?? null;
  pending.delete(id);
  return u;
};
