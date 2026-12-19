"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, EmptyState, th, td } from "./ui";
import { ListSkeleton } from "../Skeleton";
import { useLatestRequest } from "@/app/lib/client/lifecycle";

interface Status {
  settings: { secret: boolean; apiKey: boolean; agentId: boolean };
  ready: boolean;
  dryRun: boolean;
  testCaller: boolean;
  agentIdStart: string | null;
  urls: { tool: string; webhook: string };
  events: { at: string; kind: "call" | "turn"; detail: string }[];
}

const REFRESH_MS = 8000;

/** The worker phone line (Bolna): is it set up, how is it running, and what has happened on it lately. Owners only. */
export function BolnaCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);

  const nextLoad = useLatestRequest();
  const load = useCallback(async () => {
    const signal = nextLoad();
    try {
      const res = await fetch("/api/bolna/status", { signal, cache: "no-store" });
      const d = (await res.json().catch(() => ({}))) as Partial<Status> & { error?: string };
      if (signal.aborted) return;
      if (res.ok) {
        setStatus(d as Status);
        setError(null);
      } else {
        setError(d.error ?? "Could not load the phone line.");
      }
    } catch {
      /* unreachable or cancelled: keep what is shown */
    }
  }, [nextLoad]);

  useEffect(() => {
    // Initial load, then refresh every few seconds so a test call shows up while you watch.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const missing = status ? (["secret", "apiKey", "agentId"] as const).filter((k) => !status.settings[k]) : [];
  const label: Record<(typeof missing)[number], string> = { secret: "BOLNA_SECRET", apiKey: "BOLNA_API_KEY", agentId: "BOLNA_AGENT_ID" };

  return (
    <Card
      title="Bolna: worker phone line"
      actions={
        status && (
          <div className="flex items-center gap-2">
            <Badge tone={!status.ready ? "slate" : status.dryRun ? "amber" : "green"}>{!status.ready ? "Not set up" : status.dryRun ? "Dry run" : "Live"}</Badge>
            <Button size="sm" onClick={() => void load()}>Refresh</Button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Workers ring a Bolna voice agent to ask about their own pay and request an emergency advance. Dry run reads requests back but creates nothing.
          Setup: docs/BOLNA.md.
        </p>
        {error && <p className="rounded-md bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        {!status && !error && <ListSkeleton label="Loading phone line" rows={3} />}
        {status && (
          <>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
              <Row k="Secret (BOLNA_SECRET)" v={status.settings.secret ? "Set" : "Missing"} bad={!status.settings.secret} />
              <Row k="API key (BOLNA_API_KEY)" v={status.settings.apiKey ? "Set" : "Missing"} bad={!status.settings.apiKey} />
              <Row k="Agent (BOLNA_AGENT_ID)" v={status.agentIdStart ?? "Missing"} bad={!status.settings.agentId} />
              <Row k="Advance requests" v={status.dryRun ? "Dry run: nothing is created" : "Live: owner approves them"} />
              <Row k="Test caller (local only)" v={status.testCaller ? "On: browser test calls count as a worker" : "Off"} />
            </dl>
            {missing.length > 0 && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Every call is refused until {missing.map((k) => label[k]).join(", ")} {missing.length > 1 ? "are" : "is"} set.</p>}
            <div className="space-y-1 text-sm">
              <p className="font-medium text-slate-900">Addresses to paste into Bolna (the host changes when a tunnel restarts)</p>
              <p className="break-all text-slate-600">Function URL: <span className="font-mono text-xs text-slate-900">{status.urls.tool}</span></p>
              <p className="break-all text-slate-600">Webhook URL: <span className="font-mono text-xs text-slate-900">{status.urls.webhook}</span></p>
            </div>
            <div className="overflow-hidden rounded-md border border-slate-200">
              {status.events.length === 0 ? (
                <EmptyState>No phone activity yet. Place a test call and it will appear here within a few seconds.</EmptyState>
              ) : (
                <div className="max-h-72 overflow-auto">
                  <table className="min-w-full">
                    <thead>
                      <tr><th className={th}>Time</th><th className={th}>Event</th><th className={th}>What happened</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {status.events.map((e, i) => (
                        <tr key={`${e.at}-${i}`}>
                          <td className={td}>{new Date(e.at).toLocaleTimeString()}</td>
                          <td className={td}>{e.kind === "call" ? "Call ended" : "Turn"}</td>
                          <td className="px-4 py-2.5 text-sm text-slate-700">{e.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

function Row({ k, v, bad = false }: { k: string; v: string; bad?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1">
      <dt className="text-slate-500">{k}</dt>
      <dd className={bad ? "font-medium text-rose-700" : "font-medium text-slate-900"}>{v}</dd>
    </div>
  );
}
