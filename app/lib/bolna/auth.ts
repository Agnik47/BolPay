import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/** The header Bolna sends with every request (set on the custom function and on the agent webhook). */
export const SECRET_HEADER = "x-bolna-secret";

const digest = (v: string) => createHash("sha256").update(v).digest();

/**
 * Checks the shared secret in constant time. Returns an error response, or null when the request may go on.
 * With no BOLNA_SECRET configured every request is refused, so a forgotten setting never leaves the endpoint open.
 */
export function checkSecret(req: Request): NextResponse | null {
  const secret = process.env.BOLNA_SECRET;
  if (!secret) return NextResponse.json({ error: "Key not set: BOLNA_SECRET is missing on the server." }, { status: 503 });
  const given = req.headers.get(SECRET_HEADER) ?? "";
  if (!timingSafeEqual(digest(given), digest(secret))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return null;
}
