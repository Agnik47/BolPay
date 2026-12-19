import { connection, NextResponse } from "next/server";
import { checkSecret } from "@/app/lib/bolna/auth";
import { callerKeyOf, findWorkerByPhone } from "@/app/lib/bolna/caller";
import { boundWebCall } from "@/app/lib/bolna/web";
import { TERMINAL_STATUSES, type Execution } from "@/app/lib/bolna/client";
import { getDb, logAudit, runInWorkspace, saveDb, type Workspace } from "@/app/lib/server/db";

/**
 * POST /api/bolna/webhook
 * Bolna's agent webhook (Extractions tab > Webhook URL, with the x-bolna-secret header). It only records that a call
 * happened: when it ended, how long it lasted and a short summary go into the business's audit log. Nothing here
 * changes pay, advances or workers, and the transcript is not stored. Bolna sends updates while the call is still
 * running and may repeat a delivery, so only final states are logged, once per call.
 */
export async function POST(req: Request) {
  await connection();
  const denied = checkSecret(req);
  if (denied) return denied;

  let e: Execution;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    e = parsed as Execution;
  } catch {
    return NextResponse.json({ error: "Malformed JSON body" }, { status: 400 });
  }
  if (typeof e.id !== "string" || !e.status || !TERMINAL_STATUSES.has(e.status)) return NextResponse.json({ ok: true, logged: false });
  const ours = [process.env.BOLNA_AGENT_ID, process.env.BOLNA_OWNER_AGENT_ID].filter(Boolean);
  if (ours.length && !ours.includes(e.agent_id)) return NextResponse.json({ ok: true, logged: false });

  // A browser call belongs to the worker who started it; a phone call to the worker whose number it came from.
  const web = boundWebCall(e.id);
  let workspace: Workspace;
  let name: string;
  if (web) {
    workspace = web.workspace;
    if (web.role === "owner") name = `${web.name} (owner)`;
    else {
      const w = getDb(web.workspace).workers.find((x) => x.id === web.workerId);
      if (!w) return NextResponse.json({ ok: true, logged: false });
      name = w.name;
    }
  } else {
    const key = callerKeyOf(e);
    const match = key ? findWorkerByPhone(key) : null;
    if (!match?.ok) return NextResponse.json({ ok: true, logged: false });
    workspace = match.workspace;
    name = match.worker.name;
  }
  const logged = runInWorkspace(workspace, () => {
    const db = getDb(workspace);
    if (db.audit.slice(-100).some((a) => a.action === "phone.call" && a.detail.includes(e.id))) return false;
    const summary = typeof e.summary === "string" && e.summary ? `; ${e.summary.replace(/\s+/g, " ").slice(0, 200)}` : "";
    logAudit("phone.call", `${name}: call ${e.id} ${e.status}, ${Math.round(e.conversation_duration ?? 0)}s${e.termination_reason ? `, ${e.termination_reason}` : ""}${summary}`, workspace, "bolna");
    saveDb(workspace);
    return true;
  });
  return NextResponse.json({ ok: true, logged });
}
