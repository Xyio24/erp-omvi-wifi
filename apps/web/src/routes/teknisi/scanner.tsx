/** Pemindai barcode/QR SN ONT lewat BarcodeDetector + kamera belakang (Chrome Android). Tanpa dependensi. */
import { ScanLine, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { extractGponSn } from "../../pwa/scan";
import { BIG_OUTLINE } from "./ui";

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

export function BarcodeScanner({ onResult, onClose }: { onResult: (sn: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastText, setLastText] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;

    async function start() {
      try {
        const Ctor = (globalThis as unknown as { BarcodeDetector?: new (o?: { formats?: string[] }) => Detector }).BarcodeDetector;
        if (!Ctor) throw new Error("Pemindai tidak didukung browser ini");
        const detector = new Ctor({ formats: ["code_128", "code_39", "qr_code", "data_matrix", "ean_13", "itf"] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        const video = videoRef.current;
        if (!video || stopped) return;
        video.srcObject = stream;
        await video.play();
        timer = setInterval(async () => {
          if (stopped || video.readyState < 2) return;
          try {
            const codes = await detector.detect(video);
            for (const c of codes) {
              const sn = extractGponSn(c.rawValue);
              if (sn) {
                stopped = true;
                onResult(sn);
                return;
              }
              setLastText(c.rawValue.slice(0, 40));
            }
          } catch {
            // frame gagal dibaca: lanjut
          }
        }, 350);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Kamera tidak bisa dibuka");
      }
    }
    void start();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // onResult dipanggil sekali lalu pemindai ditutup induk
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black" role="dialog" aria-label="Pindai barcode SN ONT">
      <div className="flex items-center justify-between p-4 text-white">
        <p className="flex items-center gap-2 font-semibold">
          <ScanLine className="size-5" aria-hidden /> Arahkan ke barcode SN
        </p>
        <button type="button" onClick={onClose} aria-label="Tutup pemindai" className="rounded-full bg-white/15 p-3">
          <X className="size-5" />
        </button>
      </div>
      <div className="relative flex-1">
        <video ref={videoRef} playsInline muted className="size-full object-cover" />
        <div className="pointer-events-none absolute inset-x-8 top-1/3 h-1/4 rounded-xl border-2 border-white/80" />
      </div>
      <div className="space-y-2 p-4 text-center text-sm text-white">
        {error ? <p className="text-red-300">{error}. Ketik SN secara manual.</p> : <p>Barcode terbaca otomatis. SN: 4 huruf + 8 karakter (mis. ZTEG00000001).</p>}
        {lastText && !error && <p className="text-xs text-slate-300">Terbaca tapi bukan SN: {lastText}</p>}
        <button type="button" onClick={onClose} className={`${BIG_OUTLINE} w-full`}>
          Ketik manual
        </button>
      </div>
    </div>
  );
}
