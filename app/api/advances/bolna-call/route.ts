import { BolnaError, ownerLineConfigured, placeOutboundCall } from "@/app/lib/bolna/client";
import { bolnaLog } from "@/app/lib/bolna/log";
import { outboundTarget } from "@/app/lib/bolna/outbound";
import { respondOwner } from "@/app/lib/bolna/owner";
import { bindWebCall } from "@/app/lib/bolna/web";
import { getWorkspace } from "@/app/lib/server/db";
import { rateLimit } from "@/app/lib/server/http";
import { ServiceError } from "@/app/lib/server/service";

/**
 * POST: the signed-in owner asks the BolPay Owner Line agent to phone them. BolPay dials BOLNA_OWNER_PHONE (a server
 * setting, never a number from the browser), and only if that number is also listed in BOLNA_CALL_ALLOWLIST. The call is
 * noted as this owner's, and on it the agent can only deal with advance requests.
 */
export async function POST() {
  return respondOwner(async ({ session }) => {
    if (!ownerLineConfigured()) throw new ServiceError("The owner phone line isn't set up yet. Key not set: BOLNA_SECRET, BOLNA_API_KEY and BOLNA_OWNER_AGENT_ID.", 503);
    const target = outboundTarget(process.env.BOLNA_OWNER_PHONE);
    if (!target.ok) {
      throw new ServiceError(target.reason === "no_number" ? "No owner phone number is set (BOLNA_OWNER_PHONE)." : "Phone calls from the app aren't switched on for the owner number yet (BOLNA_CALL_ALLOWLIST).", 403);
    }
    rateLimit(`bolna-owner-call:${session.userId}`, 3, 10 * 60_000);
    rateLimit(`bolna-owner-call-day:${session.userId}`, 10, 24 * 60 * 60_000);
    let executionId: string;
    try {
      ({ executionId } = await placeOutboundCall(target.e164, process.env.BOLNA_OWNER_AGENT_ID));
    } catch (err) {
      console.error("Bolna owner call failed", err instanceof Error ? err.message : err);
      if (err instanceof BolnaError && err.status === 429) throw new ServiceError("The assistant is busy right now. Please try again in a minute.", 429);
      throw new ServiceError("Could not place the call. Please try again.", 502);
    }
    bindWebCall(executionId, { workspace: getWorkspace(), workerId: "", name: session.displayName || "Owner", userId: session.userId, role: "owner", channel: "call-me" });
    bolnaLog(`call ${executionId.slice(0, 8)} placed to the owner (...${target.end}) from the Advances page`);
    return { queued: true, numberEnd: target.end };
  });
}
