import "server-only";
import { addTrail, configOf } from "@/app/lib/advances/store";
import type { AdvanceRequest } from "@/app/lib/advances/types";
import { getDb, getWorkspace, logAudit, runInWorkspace, saveDb, type Workspace } from "@/app/lib/server/db";
import { BolnaError, getExecution, ownerLineConfigured, placeOutboundCall, TERMINAL_STATUSES } from "./client";
import { bolnaLog } from "./log";
import { outboundTarget } from "./outbound";
import { bindWebCall, recentWorkerCall } from "./web";

const ALERT_ACTION = "Owner phoned";
const FAILED_ACTION = "Could not phone the owner";
/** Seconds before each attempt. The request is often raised during the worker's own call, so a later try may succeed where the first did not. */
const attemptDelays = () => (process.env.BOLNA_OWNER_ALERT_RETRY_SECONDS ?? "0,25,60,120").split(",").map((x) => Math.max(0, Number(x) || 0));
const pollMs = () => Math.max(1, Number(process.env.BOLNA_OWNER_ALERT_POLL_SECONDS) || 4) * 1000;
const WAIT_FOR_WORKER_CALL_MS = 8 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A call already ringing or running reads out every waiting request, so another one right behind it adds nothing. */
const QUIET_MS = 2 * 60_000;
const lastCall = () => ((globalThis as unknown as { __bolnaOwnerAlertAt?: { at: number } }).__bolnaOwnerAlertAt ??= { at: 0 });

/**
 * When an emergency advance request lands in front of the owner (waiting for a decision, or escalated), phone the owner on the
 * Owner Line agent right away, so they don't have to press the button on the Advances page. Fire and forget: a failure
 * is logged and never touches the request. Off unless BOLNA_OWNER_AUTOCALL=true.
 *
 * Safety: the number dialled is the server's BOLNA_OWNER_PHONE (never anything a worker supplies) and must be on
 * BOLNA_CALL_ALLOWLIST; each request triggers at most one call (the trail remembers); it only rings while the owner has marked
 * themselves available; it retries a few times if Bolna refuses the first attempt (and says why on the request if every attempt fails); and it only applies to the demo business, which that one configured number belongs to. Whoever answers
 * that phone speaks as the owner, but only about advance requests, and an approval still needs a clear yes to the exact name and amount.
 */
export function phoneOwnerAboutAdvance(a: AdvanceRequest): void {
  try {
    if (process.env.BOLNA_OWNER_AUTOCALL !== "true") return; // switched off: the normal case, nothing to say
    if (!ownerLineConfigured()) {
      bolnaLog("owner alert skipped: BOLNA_SECRET, BOLNA_API_KEY or BOLNA_OWNER_AGENT_ID is not set");
      return;
    }
    const workspace = getWorkspace();
    if (workspace !== "demo" && workspace !== "zoho") {
      bolnaLog(`owner alert skipped: workspace ${workspace} is not the demo business`);
      return;
    }
    if (a.trail.some((t) => t.action === ALERT_ACTION)) return;
    if (!configOf(getDb(workspace)).ownerAvailable) {
      bolnaLog("owner alert skipped: the owner is marked away");
      return;
    }
    const target = outboundTarget(process.env.BOLNA_OWNER_PHONE);
    if (!target.ok) {
      bolnaLog(`owner alert skipped: ${target.reason === "off" ? "BOLNA_CALL_ALLOWLIST is empty" : target.reason === "no_number" ? "no BOLNA_OWNER_PHONE" : "the owner number is not on BOLNA_CALL_ALLOWLIST"}`);
      return;
    }
    const quiet = lastCall();
    if (Date.now() - quiet.at < QUIET_MS) {
      bolnaLog(`owner alert for ${a.id.slice(0, 12)} skipped: the owner was phoned less than 2 minutes ago`);
      return;
    }
    quiet.at = Date.now();
    const advanceId = a.id;
    bolnaLog(`owner alert: advance ${advanceId.slice(0, 12)} is waiting, phoning the owner (...${target.end})`);
    const workerCallId = recentWorkerCall(`${workspace}:${a.workerId}`);
    void (async () => {
      // The request is usually raised during the worker's own call. Wait until that call has ended before ringing the owner, so
      // the owner hears about it right after the worker hangs up (and Bolna is not asked for two calls at once).
      if (workerCallId) await waitForWorkerCallToEnd(workerCallId, workspace, advanceId);
      let lastError = "unknown error";
      const delays = attemptDelays();
      for (let i = 0; i < delays.length; i++) {
        if (delays[i] > 0) await sleep(delays[i] * 1000);
        try {
          const { executionId } = await placeOutboundCall(target.e164, process.env.BOLNA_OWNER_AGENT_ID);
          bindWebCall(executionId, { workspace, workerId: "", name: "Owner", userId: "bolna-owner-alert", role: "owner", channel: "call-me" });
          runInWorkspace(workspace, () => {
            const adv = getDb(workspace).advances?.find((x) => x.id === advanceId);
            if (adv) addTrail(adv, "system", ALERT_ACTION, `The owner was phoned about this request (number ending ${target.end}${i > 0 ? `, attempt ${i + 1}` : ""}).`);
            logAudit("advance.owner_called", `owner phoned about advance ${advanceId} (…${target.end})`, workspace, "bolna");
            saveDb(workspace);
          });
          bolnaLog(`call ${executionId.slice(0, 8)} placed to the owner (...${target.end}) because advance ${advanceId.slice(0, 12)} is waiting${i > 0 ? ` (attempt ${i + 1})` : ""}`);
          return;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
          bolnaLog(`owner call attempt ${i + 1} of ${delays.length} failed: ${lastError}`);
        }
      }
      quiet.at = 0; // nothing was dialled, so the next request may try again
      console.error("Could not phone the owner about an advance request:", lastError);
      try {
        runInWorkspace(workspace, () => {
          const adv = getDb(workspace).advances?.find((x) => x.id === advanceId);
          if (adv) addTrail(adv, "system", FAILED_ACTION, `${lastError.slice(0, 160)}. Use the button on the Advances page to review it by voice.`);
          saveDb(workspace);
        });
      } catch {
        /* the request is unaffected either way */
      }
    })();
  } catch (err) {
    console.error("Owner alert failed", err instanceof Error ? err.message : err);
  }
}

/** Checks Bolna every few seconds until the worker's call is over (or cannot be found, or too long has passed). */
async function waitForWorkerCallToEnd(callId: string, workspace: Workspace, advanceId: string) {
  const deadline = Date.now() + WAIT_FOR_WORKER_CALL_MS;
  let announced = false;
  while (Date.now() < deadline) {
    try {
      const e = await getExecution(callId);
      if (!e.status || TERMINAL_STATUSES.has(e.status)) return;
      if (!announced) {
        announced = true;
        bolnaLog(`owner alert: advance ${advanceId.slice(0, 12)} was raised on call ${callId.slice(0, 8)}, which is still going; the owner will be phoned when it ends`);
        runInWorkspace(workspace, () => {
          const adv = getDb(workspace).advances?.find((x) => x.id === advanceId);
          if (adv) addTrail(adv, "system", "Waiting for the worker's call to end", "The owner will be phoned as soon as the worker's call has ended.");
          saveDb(workspace);
        });
      }
    } catch (err) {
      if (err instanceof BolnaError && err.status === 404) return; // Bolna has no such call any more
    }
    await sleep(pollMs());
  }
  bolnaLog(`owner alert: the worker's call ${callId.slice(0, 8)} did not end within 8 minutes; phoning the owner anyway`);
}
