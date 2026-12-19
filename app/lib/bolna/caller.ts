import "server-only";
import type { Worker } from "@/app/lib/merchant/types";
import { getDb, listWorkspaces, type Workspace } from "@/app/lib/server/db";
import { BolnaError, callerNumber, getExecution, TERMINAL_STATUSES, type Execution } from "./client";

/**
 * Compares phone numbers by their last 10 digits, so "+91 98450 10101", "098450 10101" and "9845010101" match.
 * That is right for Indian numbers; numbers from other countries would need a fuller comparison.
 */
export function phoneKey(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/**
 * For testing without a phone: browser test calls in Bolna have no phone number. With BOLNA_TEST_CALLER set to a
 * worker's number, such a call is treated as coming from that worker. It is ignored in production and on Vercel,
 * and a call that does carry a number always uses that number.
 */
function testCallerKey(): string | null {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) return null;
  return phoneKey(process.env.BOLNA_TEST_CALLER);
}

/** The phone number key of whoever is on this call, from Bolna's record (or the local test caller when it has none). */
export function callerKeyOf(e: Execution): string | null {
  return phoneKey(callerNumber(e)) ?? testCallerKey();
}

export type WorkerMatch = { ok: true; workspace: Workspace; worker: Worker } | { ok: false; reason: "none" | "ambiguous" };

/**
 * The active worker with this phone number. Searches the demo data and every business's own data (not the
 * Zoho import, which worker pages don't use either). No match, or the same number on more than one worker,
 * is refused rather than guessed.
 */
export function findWorkerByPhone(key: string): WorkerMatch {
  const hits: { workspace: Workspace; worker: Worker }[] = [];
  for (const workspace of listWorkspaces()) {
    if (workspace === "zoho") continue;
    for (const worker of getDb(workspace).workers) if (worker.status === "active" && phoneKey(worker.phone) === key) hits.push({ workspace, worker });
  }
  if (hits.length === 1) return { ok: true, ...hits[0] };
  return { ok: false, reason: hits.length ? "ambiguous" : "none" };
}

const MAX_CALL_AGE_MS = 3 * 60 * 60_000;
const VERIFIED_FOR_MS = 20 * 60_000;
const verified = () => ((globalThis as unknown as { __bolnaCalls?: Map<string, { key: string; at: number }> }).__bolnaCalls ??= new Map());

/**
 * Who is really on this call. The call id comes from the agent's model, and the model can be talked into saying
 * anything, so the phone number is never taken from the request: it is read from Bolna's own record of the call.
 * The call must belong to our agent and still be running.
 */
export async function verifiedCaller(executionId: string): Promise<{ key: string }> {
  const cache = verified();
  const now = Date.now();
  for (const [id, v] of cache) if (now - v.at > VERIFIED_FOR_MS) cache.delete(id);
  const hit = cache.get(executionId);
  if (hit) return { key: hit.key };

  const e = await getExecution(executionId);
  if (e.agent_id !== process.env.BOLNA_AGENT_ID) throw new BolnaError("Call belongs to another agent", 403);
  if (e.status && TERMINAL_STATUSES.has(e.status)) throw new BolnaError("Call has ended", 403);
  const started = e.created_at ? Date.parse(e.created_at) : NaN;
  if (Number.isFinite(started) && now - started > MAX_CALL_AGE_MS) throw new BolnaError("Call is too old", 403);
  const key = callerKeyOf(e);
  if (!key) throw new BolnaError("Caller number is hidden", 403);
  cache.set(executionId, { key, at: now });
  return { key };
}
