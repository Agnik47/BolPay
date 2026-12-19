import { outboundTarget } from "@/app/lib/bolna/outbound";
import { bindWebCall } from "@/app/lib/bolna/web";
import { bolnaConfigured, BolnaError, mintWebCallSession } from "@/app/lib/bolna/client";
import { getWorkspace } from "@/app/lib/server/db";
import { rateLimit, respondWorker } from "@/app/lib/server/http";
import { ServiceError } from "@/app/lib/server/service";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET: can this worker talk to the Bolna agent (in the browser, or by being phoned)? Only whether it is set up; no settings are revealed. */
export async function GET() {
  return respondWorker(({ worker }) => {
    const target = outboundTarget(worker.phone);
    return {
      enabled: bolnaConfigured(),
      dryRun: process.env.BOLNA_DRY_RUN === "true",
      // The "call me" button: shown only when this worker's own number may be dialled. Only its last four digits go to the page.
      phone: bolnaConfigured() && target.ok ? { numberEnd: target.end } : null,
    };
  });
}

/**
 * POST: a signed-in worker starts a browser call with the Bolna agent. BolPay asks Bolna for a short-lived, single-use
 * call session (the API key stays on the server), notes that the new call belongs to THIS worker, and hands the session
 * to the browser. The agent's tool endpoint later trusts that note, never anything the caller or the model says, to know
 * whose pay and advances the call is about.
 */
export async function POST() {
  return respondWorker(async ({ session, worker }) => {
    if (!bolnaConfigured()) throw new ServiceError("The phone assistant isn't set up yet. Key not set: BOLNA_SECRET, BOLNA_API_KEY and BOLNA_AGENT_ID.", 503);
    rateLimit(`bolna-web:${session.userId}`, 8, 10 * 60_000);
    let minted: Awaited<ReturnType<typeof mintWebCallSession>>;
    try {
      minted = await mintWebCallSession();
    } catch (err) {
      console.error("Bolna web call session failed", err instanceof Error ? err.message : err);
      if (err instanceof BolnaError && err.status === 429) throw new ServiceError("The assistant is busy right now. Please try again in a minute.", 429);
      throw new ServiceError(err instanceof BolnaError && err.status === 503 ? err.message : "Could not start the call. Please try again.", 502);
    }
    if (typeof minted.run_id !== "string" || !RUN_ID.test(minted.run_id)) throw new ServiceError("Could not start the call. Please try again.", 502);
    const workspace = getWorkspace();
    bindWebCall(minted.run_id, { workspace, workerId: worker.id, name: worker.name, userId: `bolna:${workspace}:${worker.id}`, role: "worker", channel: "browser" });
    return minted;
  });
}
