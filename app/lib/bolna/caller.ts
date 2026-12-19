import "server-only";
import type { Worker } from "@/app/lib/merchant/types";
import { getDb, listWorkspaces, type Workspace } from "@/app/lib/server/db";
import { BolnaError, callerNumber, getExecution, TERMINAL_STATUSES, type Execution } from "./client";
import { boundWebCall } from "./web";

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

/** Who is on a call: a phone number from Bolna's record, or a worker who started the call from their signed-in page (in the browser, or by asking BolPay to phone them). */
export type VerifiedCaller =
  | { kind: "phone"; key: string }
  | { kind: "web"; workspace: Workspace; workerId: string; name: string; userId: string; role: "worker" | "owner"; channel: "browser" | "call-me" };

const verified = () => ((globalThis as unknown as { __bolnaCalls?: Map<string, { who: VerifiedCaller; at: number }> }).__bolnaCalls ??= new Map());

/**
 * Who is really on this call. The call id comes from the agent's model, and the model can be talked into saying
 * anything, so identity is never taken from the request: a phone number is read from Bolna's own record of the call,
 * and a browser call counts as a worker's only if that worker's signed-in request created it (see ./web.ts).
 * Either way the call must belong to our agent and still be running.
 */
export async function verifiedCaller(executionId: string): Promise<VerifiedCaller> {
  const cache = verified();
  const now = Date.now();
  for (const [id, v] of cache) if (now - v.at > VERIFIED_FOR_MS) cache.delete(id);
  const hit = cache.get(executionId);
  if (hit) return hit.who;

  const e = await getExecution(executionId);
  const ownerAgent = process.env.BOLNA_OWNER_AGENT_ID;
  const onOwnerLine = Boolean(ownerAgent) && e.agent_id === ownerAgent;
  if (e.agent_id !== process.env.BOLNA_AGENT_ID && !onOwnerLine) throw new BolnaError("Call belongs to another agent", 403);
  if (e.status && TERMINAL_STATUSES.has(e.status)) throw new BolnaError("Call has ended", 403);
  const started = e.created_at ? Date.parse(e.created_at) : NaN;
  if (Number.isFinite(started) && now - started > MAX_CALL_AGE_MS) throw new BolnaError("Call is too old", 403);

  const web = boundWebCall(executionId);
  // The owner line is only ever for an owner: either a signed-in owner's request started the call, or Bolna itself dialled the
  // owner's own number (BOLNA_OWNER_PHONE), for example a test call from Agent Studio. Only someone with the Bolna account can make
  // Bolna dial that number. An INBOUND call is never accepted this way, because caller ID can be faked. The worker line never accepts an owner.
  if (onOwnerLine && web?.role !== "owner") {
    const ownerKey = phoneKey(process.env.BOLNA_OWNER_PHONE);
    const t = e.telephony_data;
    if (t?.call_type === "outbound" && ownerKey && phoneKey(t.to_number) === ownerKey) {
      const who: VerifiedCaller = { kind: "web", workspace: "demo", workerId: "", name: "Owner", userId: "bolna-owner-phone", role: "owner", channel: "call-me" };
      cache.set(executionId, { who, at: now });
      return who;
    }
    throw new BolnaError("Owner line calls must be started by a signed-in owner, or dial the owner's own number", 403);
  }
  if (!onOwnerLine && web?.role === "owner") throw new BolnaError("An owner call on the worker line", 403);
  let who: VerifiedCaller;
  if (web) {
    who = { kind: "web", ...web };
  } else {
    const key = callerKeyOf(e);
    if (!key) throw new BolnaError("Caller number is hidden", 403);
    who = { kind: "phone", key };
  }
  cache.set(executionId, { who, at: now });
  return who;
}
