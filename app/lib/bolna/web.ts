import "server-only";
import type { Workspace } from "@/app/lib/server/db";

/** A browser call that a signed-in worker started from their own page. The server noted this when it created the call. */
export interface BoundWebCall {
  workspace: Workspace;
  /** Empty for an owner. */
  workerId: string;
  name: string;
  /** The id the conversation and its decisions are recorded under. */
  userId: string;
  /** Who is on the call: a worker (the worker line) or the signed-in owner (the owner line). */
  role: "worker" | "owner";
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
  const { workspace, workerId, name, userId, role, channel } = v;
  return { workspace, workerId, name, userId, role, channel };
}

const workerCalls = () => ((globalThis as unknown as { __bolnaWorkerCalls?: Map<string, { runId: string; at: number }> }).__bolnaWorkerCalls ??= new Map());

/** Notes that this worker (key: workspace:workerId) is speaking to the agent on this Bolna call. Called on every turn of a worker call. */
export function noteWorkerCall(workerKey: string, runId: string) {
  workerCalls().set(workerKey, { runId, at: Date.now() });
}

/** The Bolna call this worker was last on, if recent. Whether it is still running is for Bolna to say. */
export function recentWorkerCall(workerKey: string): string | undefined {
  const v = workerCalls().get(workerKey);
  return v && Date.now() - v.at <= KEEP_MS ? v.runId : undefined;
}

