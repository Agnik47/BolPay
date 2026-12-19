import "server-only";

/** One readable line per phone event in the terminal, so a test call can be followed live. Silent in production. Never pass secrets. */
export function bolnaLog(line: string) {
  if (process.env.NODE_ENV !== "production") console.log(`[bolna] ${line}`);
}

/** A short, single-line excerpt for logs. */
export const clip = (s: string, n = 90) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length <= n ? one : `${one.slice(0, n - 1)}…`;
};

/** First characters of a call id, enough to tell calls apart. */
export const shortId = (id: string) => id.slice(0, 8);
