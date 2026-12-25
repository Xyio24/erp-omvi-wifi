/**
 * Pemindai barcode/QR SN ONT lewat kamera belakang. Chrome Android memakai BarcodeDetector bawaan; iPhone Safari
 * (tanpa BarcodeDetector) memuat dekoder JS (pwa/scan-decoder.ts, chunk terpisah) yang membaca Code 128, QR, dan DataMatrix.
 *
 * Aksesibilitas: <dialog> bawaan lewat showModal (latar inert, fokus terkunci di dalam), Esc menutup, fokus awal
 * ke tombol tutup dan kembali ke tombol "Pindai" saat ditutup. Jarak aman layar (notch, bilah gestur) dihormati.
 */
import { ScanLine, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { StatusGlyph } from "../../components/ui";
import { extractGponSn, scanBackend } from "../../pwa/scan";
import { fitWithin, loadFrameDecoder, type FrameDecoder } from "../../pwa/scan-decoder";
import { cameraErrorText, ScannerError } from "./field-model";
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const titleId = useId();
  const statusId = useId();
  const [error, setError] = useState<string | null>(null);
  const [lastText, setLastText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Buka sebagai modal; saat dilepas kembalikan fokus ke pembuka (tombol "Pindai") bila fokus hilang
  useEffect(() => {
    const d = dialogRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (d && !d.open) d.showModal();
    closeRef.current?.focus();
    return () => {
      if (d?.open) d.close();
      const active = document.activeElement;
      if ((!active || active === document.body || !active.isConnected || d?.contains(active)) && opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function start() {
      try {
        const backend = scanBackend();
        if (!backend) throw new ScannerError("Pemindai tidak didukung browser ini");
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
        if (!stopped) setError(cameraErrorText(e));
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
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={statusId}
      onCancel={(e) => {
        // Esc: induk yang menutup (state React tetap satu sumber kebenaran)
        e.preventDefault();
        onClose();
      }}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-ink p-0 text-on-primary backdrop:bg-ink"
    >
      <div className="flex h-full flex-col pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
          <h2 id={titleId} className="flex items-center gap-2 text-base font-semibold">
            <ScanLine className="size-5" aria-hidden /> Pindai barcode SN ONT
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Tutup pemindai"
            className="inline-flex size-12 shrink-0 items-center justify-center rounded-pill bg-on-primary/15 text-on-primary transition-colors hover:bg-on-primary/25 active:bg-on-primary/35"
          >
            <X className="size-6" aria-hidden />
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          {/* width/height: petunjuk rasio saja (R-40); ukuran sebenarnya memenuhi wadah lewat size-full */}
          <video ref={videoRef} playsInline muted width={720} height={1280} className="size-full object-cover" />
          {/* Bingkai bidik: hanya penanda di atas video */}
          <div aria-hidden className="pointer-events-none absolute inset-x-8 top-1/3 h-1/4 rounded-control border-2 border-on-primary/80" />
        </div>
        {/* Panel bawah putih padat: teks ink terbaca di terik matahari (kontras 17,7:1), di atas bilah gestur */}
        <div className="shrink-0 space-y-3 rounded-t-sheet-top bg-surface px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-base text-ink">
          <div id={statusId} aria-live="polite" className="space-y-1">
            {error ? (
              <p className="flex items-start gap-2 font-medium text-danger">
                <StatusGlyph shape="square" className="mt-[7px]" /> {error}. Ketik SN secara manual.
              </p>
            ) : loading ? (
              <p>Menyiapkan pemindai…</p>
            ) : (
              <p>Arahkan kamera ke barcode SN. Terbaca otomatis; SN berisi 4 huruf + 8 karakter (mis. ZTEG00000001).</p>
            )}
            {lastText && !error && <p className="text-sm [overflow-wrap:anywhere] text-ink-soft">Terbaca tapi bukan SN: {lastText}</p>}
          </div>
          <button type="button" onClick={onClose} className={`${BIG_OUTLINE} w-full`}>
            Ketik manual
          </button>
        </div>
      </div>
    </dialog>
  );
}
