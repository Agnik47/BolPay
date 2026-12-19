"use client";

import { useEffect, useRef, useState } from "react";
import type { BolnaWebCall } from "@bolna/web-call";
import { IconMic } from "../icons";
import { Button, Notice } from "../merchant/ui";

type Phase = "checking" | "off" | "idle" | "connecting" | "live" | "ended";
/** BolPay asked Bolna to phone the worker: waiting for them to answer and finish the call. */
type Ring = "none" | "starting" | "ringing";

const WATCH_MS = 6000;
const WATCH_FOR_MS = 6 * 60_000;
interface Line {
  id: number;
  role: "user" | "assistant";
  text: string;
}

const ERROR_TEXT: Record<string, string> = {
  mint_failed: "Could not start the call. Please try again in a moment.",
  at_capacity: "The assistant is busy right now. Please try again in a few minutes.",
  microphone_denied: "Please allow the microphone in your browser to talk to the assistant.",
  connect_failed: "Could not connect the call. Check your internet and try again.",
  call_rejected: "The assistant could not take the call. Please try again.",
  autoplay_blocked: "Your browser blocked the sound. Tap the button again.",
  already_active: "A call is already running.",
};

/**
 * Talk to BolPay's Bolna voice agent. The worker is already signed in, so the server starts the call for them and remembers
 * whose call it is; the agent then answers about THEIR pay and can send an advance request for them, after they say yes to
 * the read-back. Two ways in: BolPay has Bolna phone the number on the worker's profile (POST /api/me/bolna-call), or the
 * worker talks right here in the browser (POST /api/me/bolna-session). The Bolna API key never reaches this page.
 */
export interface BolnaCallProps {
  onCallEnded?: () => void;
  /** Worker page by default; the owner's Advances page passes its own routes and wording. */
  sessionUrl?: string;
  callUrl?: string;
  heading?: string;
  intro?: string;
}

export function BolnaCall({
  onCallEnded,
  sessionUrl = "/api/me/bolna-session",
  callUrl = "/api/me/bolna-call",
  heading = "Talk to the BolPay assistant",
  intro = "Say how much you need and why, in your own language. The assistant reads your request back, and it is sent to your employer only after you say yes.",
}: BolnaCallProps) {
  const [phase, setPhase] = useState<Phase>("checking");
  const [dryRun, setDryRun] = useState(false);
  const [phoneEnd, setPhoneEnd] = useState<string | null>(null);
  const [ring, setRing] = useState<Ring>("none");
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const callRef = useRef<BolnaWebCall | null>(null);
  const endedCb = useRef(onCallEnded);
  useEffect(() => {
    endedCb.current = onCallEnded;
  }, [onCallEnded]);

  // Is the agent set up? Checked once, and cancelled if the page goes away first.
  useEffect(() => {
    const ctl = new AbortController();
    void (async () => {
      try {
        const res = await fetch(sessionUrl, { signal: ctl.signal, cache: "no-store" });
        const d = (await res.json().catch(() => ({}))) as { enabled?: boolean; dryRun?: boolean; phone?: { numberEnd: string } | null };
        if (ctl.signal.aborted) return;
        setDryRun(Boolean(d.dryRun));
        setPhoneEnd(d.phone?.numberEnd ?? null);
        setPhase(res.ok && d.enabled ? "idle" : "off");
      } catch {
        if (!ctl.signal.aborted) setPhase("off");
      }
    })();
    return () => ctl.abort();
  }, [sessionUrl]);

  // After BolPay has asked Bolna to phone the worker, look at the requests list every few seconds for a while, so a
  // request made on the call shows up without a reload. Stops by itself, and when the page goes away.
  useEffect(() => {
    if (ring !== "ringing") return;
    const started = Date.now();
    const id = setInterval(() => {
      endedCb.current?.();
      if (Date.now() - started > WATCH_FOR_MS) {
        clearInterval(id);
        setRing("none");
      }
    }, WATCH_MS);
    return () => clearInterval(id);
  }, [ring]);

  // Hang up if the worker leaves the page.
  useEffect(
    () => () => {
      void callRef.current?.stop();
      callRef.current = null;
    },
    [],
  );

  async function callMe() {
    setError(null);
    setRing("starting");
    try {
      const res = await fetch(callUrl, { method: "POST" });
      const d = (await res.json().catch(() => ({}))) as { error?: string; queued?: boolean };
      if (!res.ok || !d.queued) {
        setError(d.error ?? "Could not place the call. Please try again.");
        setRing("none");
        return;
      }
      setRing("ringing");
    } catch {
      setError("Could not reach the server. Please try again.");
      setRing("none");
    }
  }

  async function start() {
    setError(null);
    setLines([]);
    setPhase("connecting");
    try {
      const { BolnaWebCall } = await import("@bolna/web-call");
      const call = new BolnaWebCall({ sessionUrl, transcript: "final" });
      callRef.current = call;
      call.on("state-change", (state) => {
        if (state === "active") setPhase("live");
        else if (state === "connecting" || state === "ringing") setPhase("connecting");
      });
      call.on("transcript", () => setLines(call.getTranscript().filter((l) => !l.interim).slice(-8).map((l) => ({ id: l.id, role: l.role, text: l.text }))));
      call.on("call-end", () => {
        setPhase("ended");
        endedCb.current?.();
      });
      call.on("error", (e) => {
        setError(ERROR_TEXT[e.code] ?? e.message);
        setPhase("idle");
      });
      await call.start();
    } catch (e) {
      setError(ERROR_TEXT[(e as { code?: string }).code ?? ""] ?? "Could not start the call. Please try again.");
      setPhase("idle");
    }
  }

  async function hangUp() {
    await callRef.current?.stop();
  }

  if (phase === "checking") return <p className="text-sm text-slate-500">Checking the assistant…</p>;
  if (phase === "off") return <Notice tone="info">Talking to the assistant isn&apos;t available right now. Please ask your employer.</Notice>;

  const busy = phase === "connecting";
  const inBrowserCall = phase === "live" || busy;
  return (
    <div className="space-y-3" aria-live="polite">
      <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-3">
        <p className="text-sm font-medium text-slate-900">{heading}</p>
        <p className="mt-1 text-sm text-slate-600">{intro}</p>
        {dryRun && <p className="mt-1.5 text-xs text-amber-700">Test mode: requests are read back but not created.</p>}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {!inBrowserCall && phoneEnd && (
          <Button variant="primary" size="lg" onClick={() => void callMe()} disabled={ring !== "none"}>
            <IconMic className="size-4" />
            {ring === "starting" ? "Calling…" : "Call me on my phone"}
          </Button>
        )}
        {inBrowserCall ? (
          <Button variant="danger" size="lg" onClick={() => void hangUp()} disabled={busy}>
            <span className="size-2 animate-pulse rounded-full bg-rose-600" />
            {busy ? "Connecting…" : "End call"}
          </Button>
        ) : (
          <Button variant={phoneEnd ? "secondary" : "primary"} size={phoneEnd ? "md" : "lg"} onClick={() => void start()} disabled={ring !== "none"}>
            {phase === "ended" ? "Talk in the browser again" : "Or talk here in the browser"}
          </Button>
        )}
        {phase === "live" && <span className="text-sm text-slate-600">Listening… speak when you are ready.</span>}
      </div>

      {ring === "ringing" && phoneEnd && (
        <Notice tone="info">
          Calling your phone ending {phoneEnd} now. Answer it and talk to the assistant.
        </Notice>
      )}
      {error && <Notice tone="warn">{error}</Notice>}
      {phase === "ended" && !error && <Notice tone="success">Call ended. If you sent a request, it appears under My advance requests.</Notice>}

      {lines.length > 0 && (
        <ul className="max-h-48 space-y-1.5 overflow-auto rounded-md border border-slate-200 bg-white p-3 text-sm" aria-label="Conversation">
          {lines.map((l) => (
            <li key={l.id} className={l.role === "user" ? "text-slate-900" : "text-teal-800"}>
              <span className="mr-1.5 text-xs font-medium uppercase tracking-wider text-slate-400">{l.role === "user" ? "You" : "Assistant"}</span>
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
