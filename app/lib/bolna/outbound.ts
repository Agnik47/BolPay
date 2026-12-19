import "server-only";
import { phoneKey } from "./caller";

/** A phone number in international format (+91...), or null when it cannot be one. Indian 10-digit numbers get +91. */
export function toE164(raw: unknown): string | null {
  const text = String(raw ?? "").trim();
  const digits = text.replace(/\D/g, "");
  if (digits.length < 10) return null;
  if (text.startsWith("+") || text.startsWith("00")) return `+${digits.replace(/^00/, "")}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `+91${digits.slice(1)}`;
  return null;
}

export type OutboundTarget = { ok: true; e164: string; end: string } | { ok: false; reason: "off" | "no_number" | "not_allowed" };

/**
 * May BolPay phone this worker's saved number? Only when BOLNA_CALL_ALLOWLIST says so: a comma-separated list of the
 * numbers that may be dialled, or * for every worker's own number. Unset means the call-me button is off. The number
 * always comes from the worker's profile on the server, never from the browser. The demo data uses made-up numbers
 * that may belong to real people, which is why nothing is dialled until a number is listed.
 */
export function outboundTarget(workerPhone: unknown): OutboundTarget {
  const list = (process.env.BOLNA_CALL_ALLOWLIST ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (list.length === 0) return { ok: false, reason: "off" };
  const e164 = toE164(workerPhone);
  const key = phoneKey(workerPhone);
  if (!e164 || !key) return { ok: false, reason: "no_number" };
  if (!list.includes("*") && !list.some((n) => phoneKey(n) === key)) return { ok: false, reason: "not_allowed" };
  return { ok: true, e164, end: key.slice(-4) };
}
