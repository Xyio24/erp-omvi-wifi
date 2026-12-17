/**
 * Pemindai barcode/QR SN ONT lewat kamera belakang. Chrome Android memakai BarcodeDetector bawaan; iPhone Safari
 * (tanpa BarcodeDetector) memuat dekoder JS (pwa/scan-decoder.ts, chunk terpisah) yang membaca Code 128, QR, dan DataMatrix.
 */
import { ScanLine, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { extractGponSn, scanBackend } from "../../pwa/scan";
import { fitWithin, loadFrameDecoder, type FrameDecoder } from "../../pwa/scan-decoder";
import { BIG_OUTLINE } from "./ui";

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}

/** Sisi terpanjang bingkai yang didekode dekoder JS: cukup tajam untuk label, tetap ringan di iPhone. */
const DECODER_MAX_SIDE = 960;
const NATIVE_INTERVAL_MS = 350;
const DECODER_INTERVAL_MS = 250;

/** Pembaca teks barcode dari bingkai video; native atau dekoder JS. */
type FrameReader = (video: HTMLVideoElement) => Promise<string[]>;

function nativeReader(): FrameReader | null {
  const Ctor = (globalThis as unknown as { BarcodeDetector?: new (o?: { formats?: string[] }) => Detector }).BarcodeDetector;
  if (!Ctor) return null;
  try {
    const detector = new Ctor({ formats: ["code_128", "code_39", "qr_code", "data_matrix", "ean_13", "itf"] });
    return async (video) => (await detector.detect(video)).map((c) => c.rawValue);
  } catch {
    return null; // format tidak didukung perangkat: pakai dekoder JS
  }
}

function decoderReader(decoder: FrameDecoder): FrameReader {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  return async (video) => {
    if (!ctx || !video.videoWidth) return [];
    const { width, height } = fitWithin(video.videoWidth, video.videoHeight, DECODER_MAX_SIDE);
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(video, 0, 0, width, height);
    const text = decoder.decode(ctx.getImageData(0, 0, width, height));
    return text ? [text] : [];
  };
}

export function BarcodeScanner({ onResult, onClose }: { onResult: (sn: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastText, setLastText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function start() {
      try {
        const backend = scanBackend();
        if (!backend) throw new Error("Pemindai tidak didukung browser ini");
        let read = backend === "native" ? nativeReader() : null;
        let interval = NATIVE_INTERVAL_MS;
        if (!read) {
          setLoading(true);
          read = decoderReader(await loadFrameDecoder());
          interval = DECODER_INTERVAL_MS;
          setLoading(false);
        }
        if (stopped) return;
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        const video = videoRef.current;
        if (!video || stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        video.srcObject = stream;
        await video.play();
        const tick = async () => {
          if (stopped) return;
          if (video.readyState >= 2) {
            try {
              for (const raw of await read(video)) {
                const sn = extractGponSn(raw);
                if (sn) {
                  stopped = true;
                  onResult(sn);
                  return;
                }
                setLastText(raw.slice(0, 40));
              }
            } catch {
              // frame gagal dibaca: lanjut
            }
          }
          if (!stopped) timer = setTimeout(() => void tick(), interval);
        };
        void tick();
      } catch (e) {
        setLoading(false);
        setError(e instanceof Error ? e.message : "Kamera tidak bisa dibuka");
      }
    }
    void start();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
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
        {error ? (
          <p className="text-red-300">{error}. Ketik SN secara manual.</p>
        ) : loading ? (
          <p>Menyiapkan pemindai…</p>
        ) : (
          <p>Barcode terbaca otomatis. SN: 4 huruf + 8 karakter (mis. ZTEG00000001).</p>
        )}
        {lastText && !error && <p className="text-xs text-on-primary/85">Terbaca tapi bukan SN: {lastText}</p>}
        <button type="button" onClick={onClose} className={`${BIG_OUTLINE} w-full`}>
          Ketik manual
        </button>
      </div>
    </div>
  );
}
