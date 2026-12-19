# BolPay: Standard Operating Procedure

Written for: the owner and anyone who sets up, runs, demos or supports BolPay.

BolPay is a voice-first payroll app for daily-wage and gig crews. A manager marks attendance and prepares pay by typing or speaking, a rules engine calculates every rupee, a human approves, and money moves by UPI through Cashfree Payouts. Workers can see their own pay and ask for an emergency salary advance. This document says how to set it up, run it, operate it, test it, ship it and fix it. Design detail lives in the files listed in section 15.

---

## 1. The system at a glance

| Part | What it is | Where |
|---|---|---|
| App | One Next.js 16 app (React 19), App Router | `app/` |
| Sign-in and roles | Supabase Auth; roles owner / supervisor / worker in table `members` | `app/lib/auth/`, `supabase/migrations/` |
| Business data | SQLite file, one JSON document per workspace | `.data/bolpay.sqlite` (`app/lib/server/db.ts`) |
| Business logic | Workers, attendance, rules, payouts, advances | `app/lib/server/service.ts`, `advances.ts` |
| Pay maths | Deterministic, no AI | `app/lib/merchant/incentives.ts` |
| Money | Cashfree Payouts V2 (UPI), sandbox by default | `app/lib/cashfree/` |
| Voice assistant | Speech to text, Groq plans steps, server checks, text to speech | `app/lib/voice/`, `app/lib/speech/` |
| Phone line (optional) | Bolna voice agent for workers | `app/lib/bolna/`, `app/api/bolna/` |
| Integrations (optional) | Zoho People import, Cashfree MCP agent, Cashfree Relay agents | `app/lib/zoho/`, `app/lib/cashfree/mcp/`, `app/lib/relay/` |

**Roles**

| Role | Can do | Cannot do |
|---|---|---|
| Owner | Everything: workers, wages, rules, approve and retry payouts, advances, integrations | n/a |
| Supervisor | Mark attendance, overtime, deliveries for their own team; prepare payouts | Approve or move money, change wages or rules |
| Worker | `/me`: own attendance, earnings, payment history; request an advance | Anyone else's data |

**Safety principle: the model interprets, code decides.** The AI only turns speech into a structured request. Names, dates, amounts, limits and permissions are checked by code against real records. Payout amounts and UPI ids always come from server state, never from the browser or the model. Nothing that moves money runs without a human confirmation.

**Workspaces.** `demo` (seeded sample business, 25 Bengaluru riders, fixed dates around 3 Nov 2026), `zoho` (Zoho import, real dates), and `b_<businessId>` (one per business that signs up itself, starts empty).

---

## 2. Prerequisites

- Node.js 22.5 or newer (the app uses the built-in `node:sqlite`). Docker is optional.
- Accounts, only for the features you want:

| Account | Needed for | Required to start? |
|---|---|---|
| Supabase | Login and roles | Yes for real sign-in; no for demo mode |
| Cashfree (Payouts, test mode) | Sending UPI payouts | No (payouts then fail with "Key not set") |
| Groq | The voice planner and reply translation | No (voice says "language model isn't configured") |
| ElevenLabs or Sarvam | Speech to text and text to speech | No |
| Zoho People | Importing employees and attendance | No |
| Bolna | Worker phone line | No |
| Vercel | Hosting | No |

---

## 3. Configuration

All settings are environment variables. Copy `.env.example` to `.env` (or `.env.local`; Next.js reads `.env.local` first) and fill in what you use. **Every value may stay empty and the app still starts.** Never commit `.env*` (git ignores them) and never paste real values into `.env.example`, docs or chat.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Sign-in. Both set = real login. Both empty = no login (see `DEMO_MODE`). |
| `DEMO_MODE` | `true` with no Supabase keys opens the demo business as owner with no login. No access control: local use only. |
| `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET` | Payouts API keys (not the Payment Gateway keys). The secret also verifies webhooks. |
| `CASHFREE_ENVIRONMENT` | `sandbox` (default) or `production` (live money). |
| `ALLOW_LIVE_PAYOUTS` | Must be `true` for production payouts. Leave unset otherwise. |
| `CASHFREE_PUBLIC_KEY` / `CASHFREE_PUBLIC_KEY_PATH` | Signs requests so payouts work from any IP (alternative to IP whitelist). |
| `SPEECH_STT`, `SPEECH_TTS` | `sarvam` runs Sarvam; anything else runs ElevenLabs. |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_STT_MODEL`, `ELEVENLABS_TTS_MODEL` | ElevenLabs speech. |
| `SARVAM_API_KEY`, `SARVAM_STT_MODEL`, `SARVAM_TTS_MODEL`, `SARVAM_TTS_SPEAKER`, `SARVAM_TRANSLATE_MODEL` | Sarvam speech and translation. |
| `GROQ_API_KEY`, `GROQ_MODEL`, `VOICE_PLANNER_MODELS` | Planner models, tried in order on rate limits. |
| `ZOHO_*` | Zoho People import (client id and secret, data-centre URLs, optional refresh token). |
| `APP_URL`, `CASHFREE_MCP_URL`, `RELAY_WEBHOOK_PAYROLL` | Optional Cashfree MCP agent and Relay alerts. |
| `ALLOW_AUTONOMOUS_ADVANCES` | Lets the advance agent approve inside an owner's delegation when Cashfree is live. |
| `BOLNA_SECRET`, `BOLNA_API_KEY`, `BOLNA_AGENT_ID`, `BOLNA_DRY_RUN` | Phone line. See section 9. |
| `DATA_DIR`, `SQLITE_PATH` | Where the database lives. Default `.data/`; on Vercel `/tmp/bolpay-data`. |

---

## 4. First-time setup (local)

1. `git clone` the repo, then `npm install`.
2. **Supabase** (skip for demo mode):
   1. Create a project. Copy the project URL and the publishable (anon) key into `.env`.
   2. In the SQL editor run, in order, every file in `supabase/migrations/`, then `supabase/seed.sql` for the demo business and demo logins.
   3. Authentication > Settings: turn **off** "Confirm email" for the demo flow.
   4. Authentication > URL Configuration: add your site URL (and the Vercel URL once deployed).
3. Put the other keys you have in `.env` (section 3).
4. `npm run dev`, open http://localhost:3000.
5. Sign in. Demo logins (password `BolPayDemo#2026`): `owner@demo.bolpay.app`, `supervisor@demo.bolpay.app`, `ravi@demo.bolpay.app` (worker).
6. Cashfree sandbox: dashboard in Test mode > Payouts > Developers > generate API keys; Payouts > Balance > add test funds. Worker UPI ids `success@upi` and `failure@upi` give a guaranteed result.

**Run modes**

| Mode | Command | Notes |
|---|---|---|
| Development | `npm run dev` | Port 3000. |
| Production build | `npm run build` then `npm run start` | Do not build while `npm run dev` is running; it overwrites `.next`. |
| Docker, no keys | `docker compose up --build` | http://localhost:3000, demo mode, data in volume `bolpay-data`. `docker compose down -v` resets it. A `.env` file, if present, is used and turns demo mode off once the Supabase keys are set. |

---

## 5. Deployment (Vercel)

Treat Vercel as a **best-effort live preview**, not production, because data lives in `/tmp` (reset on cold starts, separate per instance). Details: `docs/DEPLOY_VERCEL.md`.

1. Run `npm run build` locally first and confirm it passes.
2. Import the GitHub repo in Vercel (Next.js, build `npm run build`, Node 22.x or 24.x).
3. Set the environment variables from section 3 in Project > Settings > Environment Variables (no quote marks around values). Leave `DATA_DIR`, `SQLITE_PATH` and `ALLOW_LIVE_PAYOUTS` unset.
4. Deploy. Environment changes only take effect after a **redeploy**.
5. Supabase: set Site URL and redirect URLs to the Vercel address. Zoho: add `https://<site>/api/zoho/callback` as a redirect URI.
6. Check: sign in as owner, open Payouts and Integrations, run one voice command.
7. Keep Cashfree on sandbox on Vercel (no fixed outbound IP; skip webhooks, the app polls status itself).

---

## 6. Operating procedure: a pay cycle

**Owner**

1. **Set up once:** complete the onboarding wizard (`/onboarding`: business, pay cycle weekly / fortnightly / monthly, team). Add workers (name, role, city, phone, daily wage, **valid UPI id** `name@bank`). Import workers from CSV or Zoho if you have them.
2. **Set the rules** (Incentives): working hours per day, overtime multiplier, daily delivery target and rate per extra unit, delivery tiers, attendance bonus.
3. **During the period:** supervisors or the owner mark attendance (present, half, absent, leave), overtime hours and delivery counts, by screen or voice. Import a delivery CSV if needed.
4. **At period end:** Payouts page > **prepare payouts** for the period (by button or voice). Each worker becomes `pending`, or `needs_review` when records are missing or conflict. `needs_review` rows cannot be approved: fix the data, then prepare again.
5. **Review** each amount and its breakdown (base, overtime, tier bonus, extra-delivery incentive, advance deduction).
6. **Approve** (or reject) pending payouts. The exact count and rupee total are shown first and need confirmation. Approval creates one Cashfree UPI transfer per worker with a fixed transfer id, so repeating a click never pays twice.
7. **Follow up** on the Transactions page: statuses `processing`, `completed` (only Cashfree `SUCCESS`), `failed`. Use **Sync** to pull current status. For `failed`, read the reason, fix it (usually the UPI id), then **Retry**. A retry first checks Cashfree that the earlier attempt really did not pay.
8. Workers see the result on `/me`.

**Supervisor:** sign in, pick your team on first login, mark attendance, overtime and deliveries for your own team only, prepare payouts by voice. Approval is owner-only.

**Worker:** sign in at `/me` (or through an invite link `/join/<token>`), check earnings and payments, ask the assistant by voice or text, add your UPI id once if none is on file.

**Inviting people:** owner or supervisor creates an invite on the Workers page. Links are one-time, last 7 days, and set the role on the server.

---

## 7. Operating procedure: emergency advances

1. A worker asks in their own language (voice or text), for example "I need 1500 rupees for a bike repair".
2. The assistant reads back amount and reason. The worker must say yes. A request that is not an emergency use, or is over the limit, is refused with the reason.
3. Pipeline: Worker agent (extracts the request) > Eligibility agent (limits in `app/lib/advances/policy.ts`) > Manager agent (owner decides, or auto-approves only inside an owner-set delegation) > Payout agent (re-checks, then pays through Cashfree).
4. **Owner:** Advances page: approve or reject (exact amount only; a different number is refused), see the audit trail, retry a failed advance (it checks Cashfree first). Set limits and delegations in the policy panel.
5. An approved advance is paid like a normal transaction and **deducted from the next salary payout** (at most half of that payout).
6. In live mode, autonomous approvals need `ALLOW_AUTONOMOUS_ADVANCES=true`.

---

## 8. Operating procedure: the voice assistant

- Open the mic button (staff) or the assistant screen (worker). Speak or type. Languages include English, Hindi and Hinglish; replies come back in the speaker's language.
- Chain steps in one sentence: "Mark Ravi and Anita present, then prepare payouts for Bengaluru riders."
- Anything that moves money shows exact figures and waits for "confirm" (or the button). "Cancel" works at any time.
- What each role may do is set per action in `app/lib/voice/catalog.json`. Workers can only ask questions, chat, get explanations and request an advance.
- There is no "pay ₹500 to X" action by design.
- Groq's free tier allows about 8,000 tokens per minute per model, so heavy testing can show "assistant is busy". Wait a minute or use a paid key.
- Speech provider: `SPEECH_STT` / `SPEECH_TTS` = `sarvam` uses Sarvam, anything else uses ElevenLabs. Urdu replies are shown as text only.
- To add an action: catalog entry, a `case` in `runStep` (`executor.ts`), eval cases, then `npm run test:voice`.

---

## 9. Operating procedure: worker phone line (Bolna)

Full detail: `docs/BOLNA.md`. Workers only.

1. **Three values.** `BOLNA_API_KEY` = the key from Bolna (Developers > API Keys, starts `bn-`). `BOLNA_AGENT_ID` = the agent's UUID (list with `GET https://api.bolna.ai/v2/agent/all`). `BOLNA_SECRET` = a long random string you create (`openssl rand -hex 32`); it is not issued by Bolna.
2. Set all three, plus `BOLNA_DRY_RUN=true`, locally and on Vercel; redeploy.
3. In Bolna, use a dedicated agent (do not reuse an agent that serves another purpose). Paste the prompt and the `bolpay_assistant` custom function from `docs/BOLNA.md`; put the same secret in the function's `x-bolna-secret` header and in the webhook headers. Set the webhook URL to `/api/bolna/webhook`. Attach a phone number.
4. Make sure each worker's phone number is on their profile. Unknown or duplicate numbers are refused.
5. **Test with a real call in dry-run mode.** Ask about pay, ask for an advance, say yes. Check the audit log shows a `phone.call` line and that no advance was created.
6. To go live for advances, set `BOLNA_DRY_RUN` to empty and redeploy. Consider a spoken PIN first, because caller ID can be faked.
7. The server never trusts a phone number from the request: it reads the caller from Bolna's own record of the call (needs `BOLNA_API_KEY` and `BOLNA_AGENT_ID`).

---

## 10. Money safety and go-live

**Never** set `CASHFREE_ENVIRONMENT=production` for a demo. Sandbox is the default and is safe.

Checklist before real money (all must be true):

- [ ] Payouts API keys for the **live** account, entered only on the server.
- [ ] Either the server's outbound IP is whitelisted in Cashfree (Payouts > Developers > Whitelist IP) or a Cashfree public key is configured. Vercel has no fixed IP, so use a host with one or the public-key method.
- [ ] `CASHFREE_ENVIRONMENT=production` and `ALLOW_LIVE_PAYOUTS=true`.
- [ ] Workers carry **real** UPI ids (Cashfree test ids are refused in live mode).
- [ ] Cashfree balance is funded.
- [ ] Data is on a persistent disk or database, not `/tmp`.
- [ ] Real sign-in is on (Supabase configured, `DEMO_MODE` not set).
- [ ] One small test payout first, then check Transactions, the audit log and the Cashfree dashboard agree.

Amounts are in INR only, with no currency conversion. A worker without a valid UPI id fails with a clear reason and can be retried after the fix.

---

## 11. Testing and verification

| Check | Command | Needs |
|---|---|---|
| Lint | `npm run lint` | nothing |
| Voice evaluation (40 dry-run conversations) | `npm run test:voice` | dev server running, Groq key |
| Advance rules and full flow (Cashfree and Groq faked) | `npm run test:advances` | Node 22.5+ |
| Zoho mapper | `node scripts/zoho-mapper-check.mjs` | nothing |
| Build | `npm run build` | nothing (stop the dev server first) |
| Smoke test | Sign in, open each page, run one voice command, prepare and approve one sandbox payout, confirm it reaches `completed` | sandbox keys |

There is no other automated test suite. Test voice changes in dry-run before real runs.

---

## 12. Source control and release

- Default branch is `main`, and it is what the public sees and what Vercel deploys. The repo is public.
- Work on a branch (`vidip/<topic>`), never directly on `main`. Open a pull request into `main`; merge only after lint passes and you have smoke-tested the change.
- Commit only code and docs. Never commit `.env*`, `.data/`, `docs/pitch/` drafts you don't want public, or any key.
- Bump `SCHEMA_VERSION` in `app/lib/server/db.ts` when the shape of the stored data changes (old files are reseeded). Optional fields do not need a bump.
- After merging, redeploy on Vercel and repeat the section 5 check.
- Before making the repo public or sharing it, search for secrets in git history.

---

## 13. Secrets: handling and rotation

1. Keys live only in `.env`, `.env.local` and the host's environment settings. `.env.example` holds names with empty values.
2. If a key is pasted into chat, a commit, a screenshot or a log, **rotate it immediately**: delete it at the provider, create a new one, update `.env`, `.env.local` and Vercel, redeploy.
3. Use a separate `BOLNA_SECRET` per environment if you like; it must match in the app, the Bolna function header and the webhook header.
4. The Supabase publishable key is safe in the browser; its secret/service key must never be used here.
5. Demo logins are public (README). Do not reuse their password anywhere.

---

## 14. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| "Wrong email or password" for a correct login, slow pages, `AuthRetryableFetchError` in the terminal | Supabase unreachable: project paused or deleted (its hostname no longer resolves). The login code shows this message for any failure. | Check the Supabase dashboard; restore or recreate the project (migrations, new URL and key everywhere, redeploy). Locally: remove the two Supabase variables and set `DEMO_MODE=true`. |
| Voice panel: "Could not reach the server. Type the command instead." | The audio upload to `/api/voice-input` got no response at all (network, blocker, bad deployment) | Browser F12 > Network: check the `voice-input` request status; try a private window; confirm the deployed commit; check Vercel function logs. |
| "Key not set" on payouts | `CASHFREE_CLIENT_ID` / `SECRET` missing | Set them (Payouts keys), redeploy. Failed transfers can be retried afterwards. |
| "Cashfree rejected the transfer ... IP not whitelisted" | Neither IP whitelist nor public key configured | Whitelist the server IP or set `CASHFREE_PUBLIC_KEY`. |
| Payout fails for insufficient balance | No sandbox test funds | Payouts > Balance > add test funds. |
| Payout stays "processing" | Waiting for Cashfree | Press Sync; wait for the webhook; after about 2 minutes with no record it becomes retry-safe. |
| "The language model isn't configured" / "assistant is busy" | No Groq key, or free-tier rate limit | Set `GROQ_API_KEY`; wait a minute. |
| "Text-to-speech / Speech-to-text is not configured" | No key for the chosen speech provider | Set the ElevenLabs or Sarvam key, check `SPEECH_STT`/`SPEECH_TTS`. |
| Phone line says "Key not set" or "can't help with this call" | `BOLNA_SECRET`, `BOLNA_API_KEY` or `BOLNA_AGENT_ID` missing or wrong; call not from this agent or already ended | Fix the three values, redeploy, test a live call. |
| Phone line: "I don't know this phone number" | Number not on any worker, or on two | Fix the phone on the Workers page. |
| `docker compose up` build hangs at `npm ci` | Slow network inside Docker | Retry; check Docker's network; run without Docker instead. |
| Port 3000 busy | Dev server already running | Stop it, or run `docker compose` on another host port. |
| "is not a function" right after an edit | Turbopack served a stale module | Change the file's content again and retry; restart `npm run dev`. |
| Data vanished on Vercel | `/tmp` storage reset | Expected; re-seed, or move to a persistent host or database. |

---

## 15. Known limitations

- Data store is a local SQLite file: not serverless-safe, single host.
- Voice and phone conversations are kept in server memory (about 15 to 30 minutes); another instance loses a pending confirmation, and the user is asked again.
- Zoho workspace and Zoho data never overwrite `dailyWage` or `payoutUpi`.
- Phone line: matches numbers by their last 10 digits (India), and caller ID can be spoofed.
- The privacy page may still name Sarvam only; ElevenLabs is the default speech provider.
- Cashfree live payouts need a fixed IP or the public-key method.

---

## 16. Reference documents

`README.md` (overview and diagrams) · `docs/PRD.md` (requirements) · `docs/BUILT.md`, `docs/REMAINING.md` (status) · `docs/VOICE.md` (voice stack) · `docs/ADVANCES.md` (advances) · `docs/BOLNA.md` (phone line) · `docs/DEPLOY_VERCEL.md` · `docs/DEMO.md`, `docs/DEMO_VIDEO.md`, `docs/DEMO_RELAY.md` (demo scripts) · `docs/PITCH_NUMBERS.md` · `CLAUDE.md` (developer guide).
