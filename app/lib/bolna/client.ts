import "server-only";

/** Overridable only so tests can point at a fake Bolna. */
const BASE = process.env.BOLNA_API_URL || "https://api.bolna.ai";
const EXECUTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Final call states. Nothing a caller says on a call in one of these is accepted. */
export const TERMINAL_STATUSES = new Set(["completed", "no-answer", "busy", "failed", "canceled", "stopped", "error", "balance-low"]);

export class BolnaError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export interface Execution {
  id: string;
  agent_id?: string;
  status?: string;
  created_at?: string;
  user_number?: string;
  summary?: string | null;
  termination_reason?: string | null;
  conversation_duration?: number;
  telephony_data?: { from_number?: string; to_number?: string; call_type?: string } | null;
}

/** Everything the phone line needs is set: the secret, a Bolna API key (to look calls up) and the agent's id. */
export const bolnaConfigured = () => Boolean(process.env.BOLNA_SECRET && process.env.BOLNA_API_KEY && process.env.BOLNA_AGENT_ID);

/** The owner line (a second Bolna agent, for owners to review advance requests by voice) is set up too. */
export const ownerLineConfigured = () => Boolean(process.env.BOLNA_SECRET && process.env.BOLNA_API_KEY && process.env.BOLNA_OWNER_AGENT_ID);

/** Fetches one call from Bolna's own records. */
export async function getExecution(id: string): Promise<Execution> {
  if (!EXECUTION_ID.test(id)) throw new BolnaError("Not a call id", 400);
  const key = process.env.BOLNA_API_KEY;
  if (!key) throw new BolnaError("Key not set: BOLNA_API_KEY is missing on the server.", 503);
  const res = await fetch(`${BASE}/executions/${id}`, { headers: { Authorization: `Bearer ${key}` }, cache: "no-store", signal: AbortSignal.timeout(6_000) });
  if (res.status === 404) throw new BolnaError("No such call", 404);
  if (!res.ok) throw new BolnaError(`Bolna answered ${res.status}`, 502);
  return (await res.json()) as Execution;
}

/** The person's own phone number on a call: the caller on an inbound call, the person dialled on an outbound one. */
export function callerNumber(e: Execution): string | undefined {
  const t = e.telephony_data;
  if (t?.call_type === "outbound") return t.to_number;
  if (t?.call_type === "inbound") return t.from_number;
  return e.user_number ?? t?.from_number;
}

/**
 * Asks Bolna for a short-lived, single-use web call session for our agent. The browser gets this JSON (it holds the
 * connection details and the call's `run_id`), never the API key.
 */
export async function mintWebCallSession(agentId: string | undefined = process.env.BOLNA_AGENT_ID): Promise<Record<string, unknown> & { run_id?: string }> {
  const key = process.env.BOLNA_API_KEY;
  if (!key || !agentId) throw new BolnaError("Key not set: BOLNA_API_KEY and BOLNA_AGENT_ID are required.", 503);
  const res = await fetch(`${BASE}/web-call/session`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ agent_id: agentId }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new BolnaError(`Bolna answered ${res.status}`, res.status === 429 ? 429 : 502);
  return (await res.json()) as Record<string, unknown> & { run_id?: string };
}

/**
 * Asks Bolna to phone a number with our agent (POST /call). Bolna dials from the account's default number. Returns the
 * call's execution id, which is how the call is recognised when the agent later calls our tool endpoint.
 */
export async function placeOutboundCall(recipientE164: string, agentId: string | undefined = process.env.BOLNA_AGENT_ID): Promise<{ executionId: string }> {
  const key = process.env.BOLNA_API_KEY;
  if (!key || !agentId) throw new BolnaError("Key not set: BOLNA_API_KEY and BOLNA_AGENT_ID are required.", 503);
  const res = await fetch(`${BASE}/call`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ agent_id: agentId, recipient_phone_number: recipientE164 }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as { execution_id?: string; message?: string };
  if (!res.ok || typeof body.execution_id !== "string") {
    throw new BolnaError(`Bolna answered ${res.status}${body.message ? `: ${String(body.message).slice(0, 120)}` : ""}`, res.status === 429 ? 429 : 502);
  }
  return { executionId: body.execution_id };
}
