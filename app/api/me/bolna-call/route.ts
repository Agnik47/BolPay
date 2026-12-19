import { bolnaConfigured, BolnaError, placeOutboundCall } from "@/app/lib/bolna/client";
import { bolnaLog } from "@/app/lib/bolna/log";
import { outboundTarget } from "@/app/lib/bolna/outbound";
import { bindWebCall } from "@/app/lib/bolna/web";
import { getWorkspace } from "@/app/lib/server/db";
import { rateLimit, respondWorker } from "@/app/lib/server/http";
import { ServiceError } from "@/app/lib/server/service";

/**
 * POST: the signed-in worker asks the BolPay agent to phone them. BolPay dials the number saved on THEIR profile (never
 * a number from the browser), and only if that number is listed in BOLNA_CALL_ALLOWLIST. The new call is noted as this
 * worker's, so the agent's tool endpoint knows whose pay and advances it is about.
 */
export async function POST() {
  return respondWorker(async ({ session, worker }) => {
    if (!bolnaConfigured()) throw new ServiceError("The phone assistant isn't set up yet. Key not set: BOLNA_SECRET, BOLNA_API_KEY and BOLNA_AGENT_ID.", 503);
    const target = outboundTarget(worker.phone);
    if (!target.ok) {
      throw new ServiceError(
        target.reason === "no_number"
          ? "There is no phone number on your profile. Ask your employer to add it."
          : "Phone calls from the app aren't switched on for your number yet. Ask your employer.",
        403,
      );
    }
    rateLimit(`bolna-call:${session.userId}`, 3, 10 * 60_000);
    rateLimit(`bolna-call-day:${session.userId}`, 10, 24 * 60 * 60_000);
    let executionId: string;
    try {
      ({ executionId } = await placeOutboundCall(target.e164));
    } catch (err) {
      console.error("Bolna call failed", err instanceof Error ? err.message : err);
      if (err instanceof BolnaError && err.status === 429) throw new ServiceError("The assistant is busy right now. Please try again in a minute.", 429);
      throw new ServiceError("Could not place the call. Please try again.", 502);
    }
    const workspace = getWorkspace();
    bindWebCall(executionId, { workspace, workerId: worker.id, name: worker.name, userId: `bolna:${workspace}:${worker.id}`, role: "worker", channel: "call-me" });
    bolnaLog(`call ${executionId.slice(0, 8)} placed to ${worker.name} (...${target.end}) from the call-me button`);
    return { queued: true, numberEnd: target.end };
  });
}
