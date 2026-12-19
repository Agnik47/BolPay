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
