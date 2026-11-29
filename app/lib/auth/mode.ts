// Which sign-in setup this server has. Read at runtime (also by the proxy), so no "server-only" here.

/** Logins and roles need a Supabase project. */
export const supabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);

/**
 * No Supabase keys and DEMO_MODE=true: every visitor is the owner of the seeded demo business, with no login.
 * Both conditions are required, so a real deployment that loses its keys stays locked instead of opening up,
 * and setting the keys switches demo mode off.
 */
export const demoMode = !supabaseConfigured && process.env.DEMO_MODE === "true";

export const AUTH_NOT_CONFIGURED =
  "Key not set: sign-in and invites need NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.";
