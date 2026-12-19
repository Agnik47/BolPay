# Phone line for workers (Bolna)

A worker rings a number; a Bolna voice agent answers and talks to BolPay through one custom function. Workers only:
their own pay and attendance, explanations, and emergency advance requests. Nothing else is possible on this line,
because the call runs in the same worker mode as the app (`roles` in `app/lib/voice/catalog.json`).

```
worker phone -> Bolna agent --(custom function, x-bolna-secret)--> POST /api/bolna/tool
                                                                     |- checks the secret
                                                                     |- asks Bolna "who is on call <execution_id>?"   (BOLNA_API_KEY)
                                                                     |- finds the active worker with that number
                                                                     '- runs the normal worker turn (handleTurn), returns { speech, awaiting }
Bolna agent --(webhook, x-bolna-secret)--> POST /api/bolna/webhook  -> one audit-log line per finished call
```

## How it stays safe
- **The caller's number never comes from the request.** The agent's model passes `execution_id`; BolPay looks that call
  up in Bolna's own records (`GET /executions/{id}`) and reads the number from there. The call must belong to
  `BOLNA_AGENT_ID` and still be running. A caller who talks the model into other words cannot change who they are.
- **No match, or two workers with one number, is refused**, never guessed. Numbers are compared by their last 10 digits (India).
- **An advance needs a spoken yes** to the read-back, then goes through the normal pipeline (eligibility, manager, payment)
  with BolPay's own limits. The phone agent never decides anything about money.
- With no `BOLNA_SECRET` the endpoints answer 503 to everyone. Requests with a wrong secret get 403.
- The webhook stores status, length and a 200-character summary in the audit log (`phone.call`). No transcript, no recording.
- Caller ID can be faked by a determined attacker who also knows a worker's number. If that matters to you, add a PIN
  before turning advances on for real money, or set `BOLNA_DRY_RUN=true`.

## Setup
1. **Server settings** (Vercel: Project > Settings > Environment Variables, then redeploy): `BOLNA_SECRET` (long random),
   `BOLNA_API_KEY`, `BOLNA_AGENT_ID`. Start with `BOLNA_DRY_RUN=true`. The site must be reachable over HTTPS.
2. **Bolna**: create an agent and attach a phone number. In the agent prompt, include the call id so the model can pass it:

   > You are BolPay's phone assistant for delivery workers. The call id is {execution_id}. For everything the caller says
   > about their pay, attendance, advances or the app, call `bolpay_assistant` with that call id and the caller's words,
   > then say the returned `speech` to the caller exactly as it is, in the language it is written. If `awaiting` is
   > "confirm", wait for a yes or no and pass it on in the caller's words. Never answer these questions yourself.

3. **Custom function** (Agent > Tools > Custom function > Write manually). Replace `YOUR-SITE` and the secret:

```json
{
  "name": "bolpay_assistant",
  "description": "Call this for EVERYTHING the caller says about their pay, salary, earnings, attendance, emergency salary advance, or how BolPay works, including short answers like yes, no, confirm or cancel while a request is being confirmed.",
  "pre_call_message": "One moment.",
  "parameters": {
    "type": "object",
    "properties": {
      "execution_id": { "type": "string", "description": "The call id from the prompt. Pass it exactly." },
      "caller_said": { "type": "string", "description": "What the caller just said, in their own words and language." }
    },
    "required": ["execution_id", "caller_said"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "param": { "execution_id": "%(execution_id)s", "caller_said": "%(caller_said)s" },
    "url": "https://YOUR-SITE/api/bolna/tool",
    "headers": { "x-bolna-secret": "THE-SAME-VALUE-AS-BOLNA_SECRET" }
  }
}
```

4. **Webhook** (Agent > Extractions tab): URL `https://YOUR-SITE/api/bolna/webhook`, turn on "Add headers" and add
   `x-bolna-secret`. Use "Send test" to check the secret (a test call is acknowledged and not logged).
5. **Workers' phone numbers** must be on their profile (Workers page). Bolna calls your site from 13.203.39.153,
   13.126.9.249 and 13.202.133.53; BolPay has no IP allowlist, so nothing to open unless you add a firewall.

## Test it without a phone
```bash
curl -s -X POST https://YOUR-SITE/api/bolna/tool -H 'content-type: application/json' -H 'x-bolna-secret: ...' \
  -d '{"execution_id":"<id of a running call>","caller_said":"how much will I get paid this period?"}'
```
A real, running call id is required, because the caller is read from Bolna. For local tests `BOLNA_API_URL` can point at a fake Bolna.

## Owner line: review advance requests by voice (Advances page)
A second Bolna agent, **BolPay Owner Line** (`BOLNA_OWNER_AGENT_ID`), lets the signed-in owner hear which advance requests are waiting and
approve or reject them by voice. The Advances page has a **Review requests by voice** card with **Call me on my phone** (dials
`BOLNA_OWNER_PHONE`) and **Or talk here in the browser**.
- **Identity:** the call is created by the owner's signed-in request and noted as theirs (`/api/advances/bolna-call`, `/api/advances/bolna-session`).
  The tool endpoint refuses any owner-line call that no signed-in owner started, and any owner call on the worker line.
- **What an owner may do on a call:** only `approve_advance`, `reject_advance` and read-only questions (`onlyActions` in
  `app/lib/voice/executor.ts`). Payouts, wages, attendance and settings are refused and stay in the app.
- **What the agent may claim:** every tool reply carries `changed` (true only when an approval, rejection or request was really carried out, never in a dry run). The
  agents' prompts forbid saying anything was approved, rejected or sent unless the reply's own words say so. On the owner line the planner only sees
  approve, reject and read-only questions, and an approve or reject request that doesn't say "advance" is read as an advance request (`owner-text.ts`).
- **Which calls the Owner Line accepts:** one started by a signed-in owner's request (the button, or the automatic call), or an **outbound** call that Bolna
  dialled to `BOLNA_OWNER_PHONE` (for example a test call from Agent Studio, which uses the `demo` dataset). An inbound call is never accepted, even from the
  owner's number, because caller ID can be faked. Anything else is refused and the agent says it is having trouble.
- **Safety of an approval:** the same voice approval as in the app. It reads back the exact worker and amount, needs a clear yes, refuses a
  different amount, and only then sends the payment through Cashfree. `BOLNA_DRY_RUN=true` rehearses it without approving or paying.
- **Settings:** `BOLNA_OWNER_AGENT_ID`, `BOLNA_OWNER_PHONE`, and the same number in `BOLNA_CALL_ALLOWLIST`. The call webhook goes to the same
  `/api/bolna/webhook`. Create the agent like the worker agent, with an owner prompt and the same `bolpay_assistant` function.

### Automatic call to the owner when a request arrives
With `BOLNA_OWNER_AUTOCALL=true`, the moment a worker's advance request is waiting for the owner (or escalated), BolPay phones the owner on
the Owner Line, so nobody has to press the button (it stays on the Advances page). The hook is one line in `queue()`
(`app/lib/agents/manager-agent.ts`) calling `phoneOwnerAboutAdvance` (`app/lib/bolna/owner-alert.ts`).
- **At most one call per request** (the request's history records "Owner phoned"), and no new call within 2 minutes of the last one, because a call
  already reads out every waiting request.
- **Only while the owner is marked available** on the Advances page, and only for the demo business (the one configured owner number).
- **The number is the server's** `BOLNA_OWNER_PHONE`, and it must be on `BOLNA_CALL_ALLOWLIST`. If the call can't be placed the request is
  unaffected and the error is logged.
- **Who answers speaks as the owner**, so keep that phone safe. They can only handle advance requests, and an approval needs a clear yes to the exact
  worker and amount. Set `BOLNA_DRY_RUN=true` to rehearse approvals without paying.
- **When the call is made:** if the request was raised during the worker's own Bolna call (phone or browser), BolPay waits until that call has ended
  (it checks Bolna every few seconds, for up to 8 minutes) and then phones the owner, so the owner hears about it right after the worker hangs up.
  A request raised with no live worker call (for example typed in the app) rings the owner immediately. The Owner Line greets with
  "There may be advance requests waiting for your decision. Shall I read them?".
- **Retries and failures:** if Bolna refuses the call (for example while the worker's own call is still live, since the request is raised during
  that call), BolPay tries again after 25, 60 and 120 seconds. If every attempt fails, the request's history says "Could not phone the owner" with
  Bolna's reason, and the terminal shows each attempt as a `[bolna] owner call attempt …` line.
- Turn it off by emptying `BOLNA_OWNER_AUTOCALL`.

## "Call me on my phone" button (BolPay phones the worker)
The same card has a **Call me on my phone** button (`POST /api/me/bolna-call`). BolPay asks Bolna to phone the number saved on
the worker's own profile; the worker answers and talks to the agent, exactly like a call they made themselves.
- The number is read from the worker's profile on the server, never from the browser, and it is only dialled if it is listed in
  `BOLNA_CALL_ALLOWLIST` (comma separated; `*` allows every worker's own number; empty turns the button off). Keep it to your
  own test numbers while the demo data has made-up numbers.
- Bolna dials from the account's default number (the same line Agent Studio's test call uses). Each call uses Bolna minutes.
- Limits: 3 calls per 10 minutes and 10 per day per worker, and Bolna's own rate limit (429).
- The new call is noted as this worker's when it is created, so the agent's tool endpoint knows whose call it is.

## Talking to the agent from the worker's page (browser call)
On `/me`, the Emergency advance card has a **Talk to the BolPay agent** button (`app/components/worker/BolnaCall.tsx`). It uses
Bolna's Web Call SDK (`@bolna/web-call`), so no phone or phone number is involved.

```
worker's browser --POST /api/me/bolna-session--> BolPay (worker must be signed in)
BolPay --POST https://api.bolna.ai/web-call/session (BOLNA_API_KEY, agent id)--> Bolna: a 2-minute, single-use session + run_id
BolPay notes "run_id belongs to this worker" (app/lib/bolna/web.ts), returns the session to the browser
browser connects to the agent; the agent calls /api/bolna/tool with execution_id = run_id
tool route: verifies the call with Bolna as before, then uses the worker noted at step 3 (no phone number needed)
```
- The Bolna API key stays on the server. Identity comes from the worker's login, never from the agent's model or the caller.
- It needs the same three settings as the phone line, and shows only when they are set. `BOLNA_DRY_RUN=true` applies here too.
- Bolna limits how fast sessions can be created (HTTP 429); the page then asks the worker to try again in a minute.
- The original typed / recorded request form is still in `AdvanceCard.tsx`, commented out. Remove the comment markers to bring it back.

## Testing without a phone (browser test call)
Bolna's browser test calls have no caller phone number, so the line would refuse them. For local testing only, set
`BOLNA_TEST_CALLER` to a worker's phone number (for example `+91 98450 10101`, Ravi in the demo data) and restart the
server. A call that has no number is then treated as coming from that worker. A call that does carry a number always uses
that number. The setting is ignored when `NODE_ENV=production` or on Vercel, so it cannot weaken the real phone line.
Leave it empty everywhere except your own machine.

## Limits
- A conversation is kept in server memory (30 minutes), like the app's. On Vercel a second instance can lose a pending
  confirmation; the worker is then simply asked again.
- Checked against Bolna's documentation, not against a live Bolna account: how the inbound caller appears in
  `telephony_data` (`call_type`, `from_number`) and that `{execution_id}` is filled in the prompt. Verify with one real call.
- Calls from numbers outside India need a fuller number comparison (`app/lib/bolna/caller.ts`, `phoneKey`).
