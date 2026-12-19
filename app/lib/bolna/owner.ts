import "server-only";
import { connection, NextResponse } from "next/server";
import type { SessionContext } from "@/app/lib/auth/dal";
import { OWNER, requireApiRole, withRequestWorkspace } from "@/app/lib/server/http";
import { ServiceError } from "@/app/lib/server/service";

/**
 * Like respondWorker, for routes the signed-in OWNER calls from the Advances page. Runs in the owner's own dataset (the
 * demo/zoho choice for the demo business, their own business otherwise) and returns only what `fn` returns.
 */
export async function respondOwner(fn: (ctx: { session: SessionContext }) => Promise<Record<string, unknown>> | Record<string, unknown>) {
  await connection();
  return withRequestWorkspace(async () => {
    try {
      const session = await requireApiRole(OWNER);
      return NextResponse.json(await fn({ session }));
    } catch (err) {
      if (err instanceof ServiceError) return NextResponse.json({ error: err.message }, { status: err.status });
      console.error(err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  });
}
