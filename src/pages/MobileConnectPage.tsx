import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Icon } from "../components/Icon";
import { useToast } from "../context/ToastContext";
import { humanizeError } from "../lib/errors";
import {
  invokeTauri,
  isTauriRuntime,
  listenTauri,
  type LanLogEvent,
  type LanServerStatus,
} from "../lib/tauri";

interface LanLogItem {
  id: number;
  level: string;
  message: string;
  time: string;
}

export function MobileConnectPage() {
  const toast = useToast();
  const desktop = isTauriRuntime();
  const [status, setStatus] = useState<LanServerStatus>({
    running: false,
    ip: "127.0.0.1",
    port: 9420,
    token: "",
    qrPayload: "",
    peers: 0,
  });
  const [portInput, setPortInput] = useState(9420);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<LanLogItem[]>([]);

  const pushLog = useCallback((level: string, message: string) => {
    setLogs((prev) => [
      {
        id: Date.now() + Math.random(),
        level,
        message,
        time: new Date().toLocaleTimeString("id-ID", { hour12: false }),
      },
      ...prev.slice(0, 49),
    ]);
  }, []);

  useEffect(() => {
    if (!desktop) return;
    void invokeTauri<LanServerStatus>("get_lan_server_status")
      .then((st) => {
        setStatus(st);
        setPortInput(st.port);
      })
      .catch(() => undefined);

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const reg = (p: Promise<() => void>) => {
      void p.then((fn) => {
        if (cancelled) fn();
        else unlisteners.push(fn);
      });
    };

    reg(
      listenTauri<LanLogEvent>("lan-log", (ev) => {
        pushLog(ev.level, ev.message);
      }),
    );

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [desktop, pushLog]);

  async function handleToggle() {
    if (!desktop || busy) return;
    setBusy(true);
    try {
      if (status.running) {
        const st = await invokeTauri<LanServerStatus>("stop_lan_server");
        setStatus(st);
        toast.info("LAN Server dihentikan");
      } else {
        const st = await invokeTauri<LanServerStatus>("start_lan_server", {
          port: portInput,
        });
        setStatus(st);
        toast.success("LAN Server aktif", `Siap pairing di ${st.ip}:${st.port}`);
      }
    } catch (err) {
      toast.error("Gagal mengubah status LAN Server", humanizeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="panel p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold">Mobile Connect (LAN Stream Deck)</h2>
            <p className="text-xs text-muted">
              Hubungkan aplikasi Android VERRGEAR ke PC melalui jaringan Wi-Fi lokal dengan latensi ~0ms.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={1024}
              max={65535}
              disabled={status.running || !desktop}
              value={portInput}
              onChange={(e) => setPortInput(Number(e.target.value) || 9420)}
              className="input h-9 w-24 font-mono text-xs"
            />
            <button
              type="button"
              disabled={!desktop || busy}
              onClick={() => void handleToggle()}
              className={`btn h-9 ${status.running ? "btn-primary" : "btn-secondary"}`}
            >
              <Icon name="radio" size={14} />
              {status.running ? "Stop Server" : "Start Server"}
            </button>
          </div>
        </div>

        <div className="mt-6 grid gap-6 md:grid-cols-[220px_1fr]">
          <div className="flex flex-col items-center justify-center border border-line bg-white p-4">
            {status.running && status.qrPayload ? (
              <QRCodeSVG value={status.qrPayload} size={180} level="M" />
            ) : (
              <div className="flex h-[180px] w-[180px] items-center justify-center text-center text-xs text-zinc-500">
                Klik Start Server untuk membuat QR Code Pairing
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="border border-line bg-ink p-3">
                <p className="text-[11px] text-muted">Local IP &amp; Port</p>
                <p className="mono mt-1 text-sm font-bold text-text">
                  {status.ip}:{status.port}
                </p>
              </div>
              <div className="border border-line bg-ink p-3">
                <p className="text-[11px] text-muted">Status</p>
                <p className={`mt-1 text-sm font-bold ${status.running ? "text-ok" : "text-muted"}`}>
                  {status.running ? "ONLINE — Menunggu Koneksi HP" : "OFFLINE"}
                </p>
              </div>
              <div className="border border-line bg-ink p-3">
                <p className="text-[11px] text-muted">Peer terhubung</p>
                <p className="mono mt-1 text-sm font-bold text-text">
                  {status.peers} / 4
                </p>
                <p className="mt-0.5 text-[10px] text-dim">
                  Token wajib via <span className="mono">?token=</span>
                </p>
              </div>
            </div>

            <div className="border border-line bg-ink p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-muted">WebSocket Pairing URL</p>
                {status.qrPayload && (
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(status.qrPayload);
                      toast.success("URL Pairing disalin");
                    }}
                    className="btn btn-quiet h-6 px-2 text-[11px]"
                  >
                    Copy URL
                  </button>
                )}
              </div>
              <p className="mono mt-1 truncate text-xs text-text">
                {status.qrPayload || "—"}
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="panel p-6">
        <h3 className="mb-1 text-sm font-bold">Perintah Stream Deck</h3>
        <p className="mb-3 text-xs text-muted">
          Enam perintah ini diterima dari HP dan langsung dijalankan di PC (tanpa login ulang).
        </p>
        <div className="grid gap-px border border-line bg-line sm:grid-cols-2">
          {[
            { cmd: "TOGGLE_MUTE_MIC", desc: "Mute / unmute mikrofon default (Core Audio)" },
            { cmd: "PLAY_SOUNDBOARD", desc: "Payload { url } — http(s) atau path /…" },
            { cmd: "QUEUE_NEXT", desc: "Tandai antrean teratas selesai" },
            { cmd: "QUEUE_KICK", desc: "Payload { id } / { viewer } / { index }" },
            { cmd: "TRIGGER_HOTKEY", desc: "Payload { action: toggle_overlay | … }" },
            { cmd: "QUICK_OPTIMIZE", desc: "Quick Clean temp + RAM standby" },
          ].map((item) => (
            <div key={item.cmd} className="bg-ink px-3 py-2.5">
              <p className="mono text-[11px] font-semibold text-text">{item.cmd}</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted">{item.desc}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="panel p-6">
        <h3 className="mb-3 text-sm font-bold">Live Connection Log</h3>
        <div className="max-h-56 space-y-1.5 overflow-y-auto border border-line bg-ink p-3 font-mono text-xs">
          {logs.length === 0 ? (
            <p className="text-muted">Belum ada aktivitas koneksi LAN.</p>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="flex gap-2">
                <span className="text-muted">[{l.time}]</span>
                <span
                  className={
                    l.level === "error"
                      ? "text-danger"
                      : l.level === "ok"
                        ? "text-ok"
                        : "text-text"
                  }
                >
                  {l.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
