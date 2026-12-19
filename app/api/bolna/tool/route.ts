import { connection, NextResponse } from "next/server";
import { checkSecret } from "@/app/lib/bolna/auth";
import { findWorkerByPhone, verifiedCaller, type VerifiedCaller } from "@/app/lib/bolna/caller";
import { BolnaError, bolnaConfigured } from "@/app/lib/bolna/client";
import { bolnaLog, clip, shortId } from "@/app/lib/bolna/log";
import { forOwnerLine } from "@/app/lib/bolna/owner-text";
import { noteWorkerCall } from "@/app/lib/bolna/web";
import { rateLimit } from "@/app/lib/server/http";
import { getDb, logAudit, runInWorkspace, saveDb, type Workspace } from "@/app/lib/server/db";
import { ServiceError } from "@/app/lib/server/service";
import { handleTurn } from "@/app/lib/voice/session";
import type { Worker } from "@/app/lib/merchant/types";
import type { VoiceCtx } from "@/app/lib/voice/executor";

const MAX_TEXT = 600;
/** What an owner may do on a phone call: advance requests and read-only questions. Payouts, wages and attendance stay in the app. */
const OWNER_PHONE_ACTIONS = ["approve_advance", "reject_advance", "query"] as const;

/** Bolna call id -> the assistant's conversation, so a follow-up ("yes") continues the same conversation. */
const conversations = () => ((globalThis as unknown as { __bolnaConversations?: Map<string, { sessionId: string; at: number }> }).__bolnaConversations ??= new Map());
const KEEP_MS = 30 * 60_000;

/** What the agent should say. The agent's prompt tells it to read `speech` aloud as it is. */
const say = (speech: string, extra: Record<string, unknown> = {}, status = 200) => NextResponse.json({ speech, ...extra }, { status });

/**
 * POST /api/bolna/tool  { execution_id, caller_said }
 * Called by the Bolna phone agent's custom function, for workers only. The caller is the worker whose phone number
 * Bolna's own record of the call shows; the same worker-mode assistant as in the app answers (their own pay,
 * attendance and advance requests). An advance still needs the worker to say yes to the read-back, and is then
 * approved or refused by BolPay's own rules, never by the phone agent.
 */
export async function POST(req: Request) {
  await connection();
  const denied = checkSecret(req);
  if (denied) {
    bolnaLog(`refused (${denied.status}): ${denied.status === 503 ? "BOLNA_SECRET is not set on the server" : "wrong or missing x-bolna-secret header"}`);
    return denied;
  }
  if (!bolnaConfigured()) {
    bolnaLog("refused (503): BOLNA_API_KEY or BOLNA_AGENT_ID is not set");
    return say("The phone assistant isn't set up yet.", { error: "Key not set: BOLNA_API_KEY and BOLNA_AGENT_ID are required." }, 503);
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await req.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    return say("Sorry, something went wrong. Please try again.", { error: "Malformed JSON body" }, 400);
  }
  const executionId = String(body.execution_id ?? "").trim();
  const text = String(body.caller_said ?? "").trim().slice(0, MAX_TEXT);
  if (!text) return say("I didn't catch that. Could you say it again?");

  let who: VerifiedCaller;
  try {
    who = await verifiedCaller(executionId);
  } catch (err) {
    const status = err instanceof BolnaError ? err.status : 502;
    if (status >= 500) console.error("Bolna call lookup failed", err);
    // The owner line was reached from a number that is not the owner's. Say so out loud (a plain 200, so the agent reads it as it is)
    // instead of failing silently, which makes the agent talk about "trouble".
    if (err instanceof BolnaError && err.message.startsWith("Owner line calls must be started")) {
      bolnaLog(`call ${shortId(executionId)} refused (403): not the owner's number`);
      return say("This phone is not the registered owner number, so I can't read or decide advance requests on this call. Please use the Advances page in the BolPay app, or call from the owner's number.", { error: err.message, changed: false });
    }
    bolnaLog(`call ${shortId(executionId)} refused (${status}): ${err instanceof Error ? err.message : "call check failed"}`);
    return say("Sorry, I can't help with this call right now.", { error: err instanceof Error ? err.message : "Call check failed" }, status === 404 ? 403 : status);
  }

  try {
    rateLimit(`bolna:${who.kind === "phone" ? who.key : who.userId}`, 40, 10 * 60_000);
  } catch (err) {
    bolnaLog(`call ${shortId(executionId)} rate limited`);
    return say("You have asked a lot in a short time. Please try again in a few minutes.", {}, (err as ServiceError).status);
  }

  // Who is speaking: an owner on the owner line (limited to advance requests), a worker who started the call while signed
  // in, or a worker identified by the phone number the call came from.
  let workspace: Workspace;
  let name: string;
  let userId: string;
  let ctx: VoiceCtx;
  if (who.kind === "web" && who.role === "owner") {
    workspace = who.workspace;
    name = who.name;
    userId = who.userId;
    ctx = { role: "owner", name, workerId: null, userId, onlyActions: OWNER_PHONE_ACTIONS };
  } else {
    let worker: Worker;
    if (who.kind === "web") {
      const found = runInWorkspace(who.workspace, () => getDb().workers.find((w) => w.id === who.workerId && w.status === "active"));
      if (!found) {
        bolnaLog(`call ${shortId(executionId)} web call: worker ${who.workerId} is not active or not found`);
        return say("I can't find your worker profile right now. Please ask your employer.");
      }
      workspace = who.workspace;
      worker = found;
    } else {
      const match = findWorkerByPhone(who.key);
      if (!match.ok) {
        bolnaLog(`call ${shortId(executionId)} caller ...${who.key.slice(-4)} -> ${match.reason === "ambiguous" ? "number is on more than one worker" : "no worker has this number"}`);
        return say(
          match.reason === "ambiguous"
            ? "This phone number is saved for more than one person, so I can't tell who you are. Please ask your employer to fix it."
            : "I don't know this phone number. Please ask your employer to add it to your profile, then call again.",
        );
      }
      workspace = match.workspace;
      worker = match.worker;
    }
    name = worker.name;
    userId = `bolna:${workspace}:${worker.id}`;
    ctx = { role: "worker", name, workerId: worker.id, userId };
    // So that an advance request raised on this call can phone the owner once the call has ended.
    noteWorkerCall(`${workspace}:${worker.id}`, executionId);
  }
  const map = conversations();
  const now = Date.now();
  for (const [id, c] of map) if (now - c.at > KEEP_MS) map.delete(id);

  const dryRun = process.env.BOLNA_DRY_RUN === "true";
  const view = await runInWorkspace(workspace, () =>
    handleTurn({
      sessionId: map.get(executionId)?.sessionId ?? null,
      text: ctx.onlyActions ? forOwnerLine(text) : text,
      dryRun,
      ctx,
      userId,
    }),
  );
  map.set(executionId, { sessionId: view.sessionId, at: now });
  const actions = [...new Set(view.steps.map((st) => st.action))].join(", ") || "answer";
  bolnaLog(`call ${shortId(executionId)} ${name}${ctx.role === "owner" ? " (owner)" : ""} (${workspace}${who.kind === "web" ? (who.channel === "call-me" ? ", call-me button" : ", browser call") : ""}) said "${clip(text)}" -> ${view.outcome}${view.awaiting ? `, waiting for ${view.awaiting}` : ""}${dryRun ? ", dry run" : ""} | reply: "${clip(view.speech, 110)}"`);
  // A short record for the owner's Phone line card: what kind of turn and how it ended, not what was said.
  try {
    runInWorkspace(workspace, () => {
      logAudit("phone.turn", `${name}${ctx.role === "owner" ? " (owner)" : ""}: ${actions} > ${view.outcome}${view.awaiting ? ` (waiting for ${view.awaiting})` : ""}${dryRun ? " [dry run]" : ""}`, workspace, "bolna");
      saveDb(workspace);
    });
  } catch (err) {
    console.error("Could not record phone turn", err);
  }
  // `awaiting` tells the agent whether to wait for a yes/no ("confirm") or an answer ("reply") before anything else.
  // `changed` is true only when a decision or request was really carried out on this turn (never in a dry run). The agent must not tell
  // anyone that something was approved, rejected or sent unless it is true.
  const changed = !dryRun && view.outcome === "executed" && view.steps.some((st) => st.status === "done" && st.risk !== "read");
  return say(view.speech, { awaiting: view.awaiting, changed });
}
