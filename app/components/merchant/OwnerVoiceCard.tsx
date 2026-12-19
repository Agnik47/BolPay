"use client";

import { Card } from "./ui";
import { BolnaCall } from "../worker/BolnaCall";

/**
 * Lets the owner review emergency advance requests by voice, through the BolPay Owner Line agent: a call to the owner's own
 * phone, or a browser call. On this line the agent only deals with advance requests: it reads what is waiting, and an
 * approval or rejection is only carried out after the owner says yes to the exact name and amount.
 */
export function OwnerVoiceCard() {
  return (
    <Card title="Review requests by voice">
      <BolnaCall
        sessionUrl="/api/advances/bolna-session"
        callUrl="/api/advances/bolna-call"
        heading="Talk to the BolPay owner assistant"
        intro="Ask which advance requests are waiting, then say, for example, “approve Ravi's advance”. The assistant repeats the name and amount and waits for your yes before anything is approved or paid. Only advance requests can be handled by voice; payouts stay in the app."
      />
    </Card>
  );
}
