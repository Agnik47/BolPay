import { mintWebCallSession, BolnaError, ownerLineConfigured } from "@/app/lib/bolna/client";
import { outboundTarget } from "@/app/lib/bolna/outbound";
import { respondOwner } from "@/app/lib/bolna/owner";
import { bindWebCall } from "@/app/lib/bolna/web";
import { getWorkspace } from "@/app/lib/server/db";
import { rateLimit } from "@/app/lib/server/http";
import { ServiceError } from "@/app/lib/server/service";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET: can this owner review advance requests by voice (in the browser, or by being phoned)? Nothing secret is revealed. */
export async function GET() {
  return respondOwner(() => {
    const target = outboundTarget(process.env.BOLNA_OWNER_PHONE);
    return {
      enabled: ownerLineConfigured(),
      dryRun: process.env.BOLNA_DRY_RUN === "true",
      phone: ownerLineConfigured() && target.ok ? { numberEnd: target.end } : null,
    };
  });
}

/**
 * POST: the signed-in owner starts a browser call with the BolPay Owner Line agent. As with workers, BolPay asks Bolna for a
 * short-lived session (the API key stays here), notes that the new call belongs to THIS owner in THIS dataset, and the
 * agent's tool endpoint later trusts only that note. On this line an owner may only handle advance requests.
 */
export async function POST() {
  return respondOwner(async ({ session }) => {
    if (!ownerLineConfigured()) throw new ServiceError("The owner phone line isn't set up yet. Key not set: BOLNA_SECRET, BOLNA_API_KEY and BOLNA_OWNER_AGENT_ID.", 503);
    rateLimit(`bolna-owner-web:${session.userId}`, 8, 10 * 60_000);
    let minted: Awaited<ReturnType<typeof mintWebCallSession>>;
    try {
      minted = await mintWebCallSession(process.env.BOLNA_OWNER_AGENT_ID);
    } catch (err) {
      console.error("Bolna owner web call session failed", err instanceof Error ? err.message : err);
      if (err instanceof BolnaError && err.status === 429) throw new ServiceError("The assistant is busy right now. Please try again in a minute.", 429);
      throw new ServiceError("Could not start the call. Please try again.", 502);
    }
    if (typeof minted.run_id !== "string" || !RUN_ID.test(minted.run_id)) throw new ServiceError("Could not start the call. Please try again.", 502);
    bindWebCall(minted.run_id, { workspace: getWorkspace(), workerId: "", name: session.displayName || "Owner", userId: session.userId, role: "owner", channel: "browser" });
    return minted;
  });
}
