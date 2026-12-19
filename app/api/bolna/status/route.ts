import { connection, NextResponse } from "next/server";
import { OWNER, requireApiRole, withRequestWorkspace } from "@/app/lib/server/http";
import { getDb } from "@/app/lib/server/db";
import { ServiceError } from "@/app/lib/server/service";

/**
 * GET /api/bolna/status (owner only): whether the phone line is set up, how it is running, the addresses to paste into
 * Bolna, and the latest phone events of this business. Reports only whether each setting exists, never its value.
 */
export async function GET(req: Request) {
  await connection();
  return withRequestWorkspace(async () => {
    try {
      await requireApiRole(OWNER);
    } catch (err) {
      const e = err as ServiceError;
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    const set = (name: string) => Boolean(process.env[name]);
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost:3000";
    const proto = req.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
    const agentId = process.env.BOLNA_AGENT_ID ?? "";
    const events = getDb()
      .audit.filter((a) => a.action.startsWith("phone."))
      .slice(-40)
      .reverse()
      .map((a) => ({ at: a.at, kind: a.action === "phone.call" ? "call" : "turn", detail: a.detail }));
    return NextResponse.json({
      settings: { secret: set("BOLNA_SECRET"), apiKey: set("BOLNA_API_KEY"), agentId: set("BOLNA_AGENT_ID") },
      ready: set("BOLNA_SECRET") && set("BOLNA_API_KEY") && set("BOLNA_AGENT_ID"),
      dryRun: process.env.BOLNA_DRY_RUN === "true",
      testCaller: Boolean(process.env.BOLNA_TEST_CALLER) && process.env.NODE_ENV !== "production" && !process.env.VERCEL,
      agentIdStart: agentId ? `${agentId.slice(0, 8)}…` : null,
      urls: { tool: `${proto}://${host}/api/bolna/tool`, webhook: `${proto}://${host}/api/bolna/webhook` },
      events,
    });
  });
}
