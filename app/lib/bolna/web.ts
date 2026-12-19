import "server-only";
import type { Workspace } from "@/app/lib/server/db";

/** A browser call that a signed-in worker started from their own page. The server noted this when it created the call. */
export interface BoundWebCall {
  workspace: Workspace;
  workerId: string;
  name: string;
  userId: string;
  /** How the call started: from the browser, or BolPay asked Bolna to phone the worker. */
  channel: "browser" | "call-me";
}

const KEEP_MS = 3 * 60 * 60_000;
const store = () => ((globalThis as unknown as { __bolnaWebCalls?: Map<string, BoundWebCall & { at: number }> }).__bolnaWebCalls ??= new Map());

/** Remembers that this Bolna call (its run id) belongs to this worker. Set only from an authenticated worker request. */
export function bindWebCall(runId: string, who: BoundWebCall) {
  const map = store();
  const now = Date.now();
  for (const [id, v] of map) if (now - v.at > KEEP_MS) map.delete(id);
  map.set(runId, { ...who, at: now });
}

export function boundWebCall(runId: string): BoundWebCall | undefined {
  const v = store().get(runId);
  if (!v || Date.now() - v.at > KEEP_MS) return undefined;
  const { workspace, workerId, name, userId, channel } = v;
  return { workspace, workerId, name, userId, channel };
}
