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
