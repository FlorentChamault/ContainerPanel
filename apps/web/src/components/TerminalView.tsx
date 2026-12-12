import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { TerminalMessage } from "@containerpanel/shared";
import { Button, Panel, PanelHeader, StatusDot } from "./ui";

/** Shell dans le conteneur d'un service. Chargé à la demande (xterm.js est volumineux). */
export default function TerminalView({ projectId, service }: { projectId: string; service: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState(0);
  const [state, setState] = useState<"connecting" | "open" | "closed">("connecting");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!container.current) return;
    setState("connecting");
    setReason("");
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 12.5,
      scrollback: 5000,
      theme: { background: "#020617", foreground: "#e2e8f0", cursor: "#38bdf8", selectionBackground: "#334155" },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container.current);
    fit.fit();

    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(
      `${scheme}://${window.location.host}/api/projects/${projectId}/services/${service}/terminal?cols=${terminal.cols}&rows=${terminal.rows}`,
    );
    socket.binaryType = "arraybuffer";
    const send = (message: TerminalMessage) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    let disposed = false;
    socket.onopen = () => {
      setState("open");
      terminal.focus();
    };
    socket.onmessage = (event) => terminal.write(new Uint8Array(event.data as ArrayBuffer));
    socket.onclose = (event) => {
      if (disposed) return;
      setState("closed");
      setReason(event.reason || "Connexion interrompue.");
      terminal.options.disableStdin = true;
    };

    terminal.onData((data) => {
      // Un gros collage dépasserait la taille maximale d'un message.
      for (let i = 0; i < data.length; i += 50_000) send({ type: "input", data: data.slice(i, i + 50_000) });
    });
    terminal.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(container.current);

    return () => {
      disposed = true;
      observer.disconnect();
      socket.close();
      terminal.dispose();
    };
  }, [projectId, service, session]);

  return (
    <Panel>
      <PanelHeader
        title={`Terminal · ${service}`}
        actions={
          state === "closed" ? (
            <>
              <span className="text-xs text-slate-400">{reason}</span>
              <Button size="sm" variant="primary" onClick={() => setSession((n) => n + 1)}>
                Rouvrir
              </Button>
            </>
          ) : (
            <StatusDot tone={state === "open" ? "ok" : "warn"}>{state === "open" ? "connecté" : "connexion…"}</StatusDot>
          )
        }
      />
      <div className="rounded-b-md bg-slate-950 p-2.5">
        <div ref={container} className="h-[60vh]" />
      </div>
    </Panel>
  );
}
