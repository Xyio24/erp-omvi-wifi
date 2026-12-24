/**
 * Isian form teknisi khusus HP: foto kamera (offline), GPS dengan akurasi yang tampil selama membaik, SN dengan
 * pemindai, material. Semua kontrol 48px dan teks 16px (Q1a); hanya token semantik.
 */
import { formatCoordinate, WO_MAX_MATERIAL_LINES, WO_MAX_PHOTOS_PER_FIELD, type AttachmentKind } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Camera, Crosshair, Image as ImageIcon, Minus, Plus, RefreshCw, ScanLine, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { Input, Select, Spinner, StatusGlyph } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import type { StatusGlyph as GlyphShape } from "../../lib/status";
import { cn } from "../../lib/utils";
import { compressPhoto, storeLocalPhoto } from "../../pwa/capture";
import { accuracyLevel, accuracyText, bestReading, GPS_GOOD_M, isGoodEnough, type AccuracyLevel, type GpsReading } from "../../pwa/gps";
import { enqueueAndFlush, useOutboxItems } from "../../pwa/hooks";
import { photoStore } from "../../pwa/local-store";
import { isLocalRef, localIdOf } from "../../pwa/outbox";
import { outbox } from "../../pwa/runtime";
import { scanBackend } from "../../pwa/scan";
import type { LatLng, WoOptions } from "../../lib/types";
import type { MaterialDraft } from "../work-orders/submission-form";
import { photoUploadKind, type UploadKind } from "./field-model";
import { tekAttachmentsQuery } from "./queries";
import { BarcodeScanner } from "./scanner";
import { BIG_INPUT, BIG_OUTLINE } from "./ui";

// ---------------------------------------------------------------------------
// Foto
// ---------------------------------------------------------------------------

/** URL pratinjau untuk foto lokal (IndexedDB), dilepas saat tidak dipakai. */
function useLocalPhotoUrls(refs: readonly string[]): Map<string, string> {
  const [urls, setUrls] = useState<Map<string, string>>(new Map());
  const key = refs.filter(isLocalRef).join("|");
  useEffect(() => {
    let cancelled = false;
    const created: string[] = [];
    void (async () => {
      const next = new Map<string, string>();
      for (const ref of key ? key.split("|") : []) {
        const rec = await photoStore.get(localIdOf(ref)).catch(() => undefined);
        if (rec) {
          const url = URL.createObjectURL(rec.blob);
          created.push(url);
          next.set(ref, url);
        }
      }
      if (!cancelled) setUrls(next);
      else created.forEach((u) => URL.revokeObjectURL(u));
    })();
    return () => {
      cancelled = true;
      created.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [key]);
  return urls;
}

/**
 * Pita status foto: tint padat dengan teks gelap 12px dan glyph (bukan teks putih 11px di atas warna, 2,8 sampai
 * 4,3:1). Kontras teks pada tint: warning #92400E 6,84; danger #B91C1C 5,91; success #1E7B34 5,09.
 */
const UPLOAD_META: Record<UploadKind, { label: string; glyph: GlyphShape; className: string }> = {
  pending: { label: "Menunggu sinyal", glyph: "clock", className: "bg-warning-tint text-warning-strong" },
  failed: { label: "Gagal unggah", glyph: "square", className: "bg-danger-tint text-danger-strong" },
  missing: { label: "Foto hilang", glyph: "square", className: "bg-danger-tint text-danger-strong" },
  sent: { label: "Terkirim", glyph: "dot", className: "bg-success-tint text-success" },
};

/** Ukuran tampil petak foto (3 kolom di HP); atribut width/height mencadangkan tempat sebelum gambar termuat (R-40). */
const THUMB_PX = 240;

export function PhotoCaptureField({
  woId,
  woCode,
  kind,
  value,
  onChange,
  max = WO_MAX_PHOTOS_PER_FIELD,
}: {
  woId: string;
  woCode: string;
  kind: AttachmentKind;
  value: string[];
  onChange: (next: string[]) => void;
  max?: number;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { confirm } = useConfirm();
  const { items } = useOutboxItems(woId);
  const remote = useQuery(tekAttachmentsQuery(woId));
  const previews = useLocalPhotoUrls(value);
  // Nilai terbaru untuk beberapa foto sekaligus (state React belum tentu sudah diperbarui)
  const latest = useRef(value);
  latest.current = value;

  const uploadState = (ref: string) => items.find((i) => i.op.type === "upload" && isLocalRef(ref) && i.op.localId === localIdOf(ref));

  async function addFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!files.length) return;
    setBusy(true);
    try {
      for (const file of files) {
        if (latest.current.length >= max) {
          toast.warning(`Maksimal ${max} foto untuk isian ini`);
          break;
        }
        const photo = await compressPhoto(file);
        const { localId, ref } = await storeLocalPhoto(woId, kind, photo);
        await enqueueAndFlush({ woId, woCode, op: { type: "upload", kind, localId, fileName: photo.fileName } });
        latest.current = [...latest.current, ref];
        onChange(latest.current);
      }
    } catch {
      toast.error("Foto tidak bisa disimpan di HP. Pastikan memori cukup.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(ref: string, n: number) {
    // Foto lapangan sulit diambil ulang: hapus selalu lewat konfirmasi, fokus awal di "Batal"
    const ok = await confirm({
      title: `Hapus foto ${n}?`,
      message: isLocalRef(ref) ? "Foto ini dihapus dari HP dan tidak jadi diunggah." : "Foto dilepas dari isian ini. Simpan atau kirim hasil agar perubahan tercatat di server.",
      confirmLabel: "Hapus foto",
      destructive: true,
    });
    if (!ok) return;
    if (isLocalRef(ref)) {
      const pending = uploadState(ref);
      if (pending) await outbox.discard(pending.id);
      await photoStore.delete(localIdOf(ref)).catch(() => undefined);
    }
    onChange(latest.current.filter((x) => x !== ref));
  }

  const full = value.length >= max;
  return (
    <div className="space-y-3">
      {value.length > 0 && (
        <ul className="grid grid-cols-3 gap-2">
          {value.map((ref, i) => {
            const local = isLocalRef(ref);
            const src = local ? previews.get(ref) : remote.data?.find((a) => a.id === ref)?.fileUrl;
            const up = uploadState(ref);
            const upKind = photoUploadKind({ local, queued: up, hasPreview: Boolean(src) });
            const meta = upKind ? UPLOAD_META[upKind] : null;
            return (
              <li key={ref} className="relative aspect-square overflow-hidden rounded-control border border-outline bg-surface-sunken">
                {src ? (
                  <img src={src} alt={`Foto ${i + 1}`} width={THUMB_PX} height={THUMB_PX} decoding="async" className="size-full object-cover" />
                ) : (
                  <span className="flex size-full items-center justify-center p-2 text-center text-sm text-ink-soft">
                    {!local && remote.isPending ? "Memuat…" : `Foto ${i + 1}`}
                  </span>
                )}
                {meta && (
                  <span className={cn("absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 px-1 py-1 text-center text-xs leading-tight font-medium", meta.className)}>
                    <StatusGlyph shape={meta.glyph} />
                    {meta.label}
                  </span>
                )}
                {/* Target 48px di pojok; lingkaran gelap 32px hanya penanda visual (putih di atas ink 85%: ≥ 11:1) */}
                <button
                  type="button"
                  onClick={() => void remove(ref, i + 1)}
                  aria-label={`Hapus foto ${i + 1}`}
                  className="group absolute top-0 right-0 inline-flex size-12 items-start justify-end p-1.5"
                >
                  <span className="inline-flex size-8 items-center justify-center rounded-pill bg-ink/85 text-on-primary transition-colors group-hover:bg-ink group-active:bg-mark-neutral">
                    <X className="size-5" aria-hidden />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => cameraRef.current?.click()} disabled={busy || full} className={BIG_OUTLINE}>
          {busy ? <Spinner className="size-5" decorative /> : <Camera className="size-5" aria-hidden />} Ambil foto
        </button>
        <button type="button" onClick={() => galleryRef.current?.click()} disabled={busy || full} className={BIG_OUTLINE}>
          <ImageIcon className="size-5" aria-hidden /> Galeri
        </button>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" tabIndex={-1} aria-hidden onChange={addFiles} />
      <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden" tabIndex={-1} aria-hidden onChange={addFiles} />
      <p className="text-sm text-ink-muted" aria-live="polite">
        {busy ? "Menyimpan foto di HP…" : `${value.length}/${max} foto.`} Foto diperkecil otomatis dan dikirim di latar belakang, juga saat sinyal lemah.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// GPS
// ---------------------------------------------------------------------------

const GPS_MAX_WAIT_MS = 15_000;

interface GpsSession {
  done: Promise<GpsReading>;
  /** Hentikan sekarang dan pakai pembacaan terbaik sejauh ini. */
  stop: () => void;
}

/**
 * Baca GPS selama ±15 dtk (berhenti lebih awal bila akurasi ≤ 15 m). Setiap pembacaan yang lebih baik dilaporkan
 * lewat onProgress, jadi teknisi melihat akurasi membaik dan boleh memakai titik yang sudah cukup.
 */
function startGps(onProgress: (best: GpsReading) => void): GpsSession {
  let finish: () => void = () => undefined;
  const done = new Promise<GpsReading>((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Browser tidak mendukung GPS"));
      return;
    }
    const readings: GpsReading[] = [];
    let watchId = 0;
    let settled = false;
    finish = () => {
      if (settled) return;
      settled = true;
      navigator.geolocation.clearWatch(watchId);
      clearTimeout(timer);
      const best = bestReading(readings);
      if (best) resolve(best);
      else reject(new Error("GPS belum mendapat sinyal. Coba di tempat terbuka."));
    };
    const timer = setTimeout(finish, GPS_MAX_WAIT_MS);
    watchId = navigator.geolocation.watchPosition(
      (p) => {
        const r = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
        readings.push(r);
        const best = bestReading(readings);
        if (best) onProgress(best);
        if (isGoodEnough(r)) finish();
      },
      (err) => {
        if (settled) return;
        // Sinyal hilang sesaat (POSITION_UNAVAILABLE/TIMEOUT) biasa terjadi saat fix membaik: tetap menunggu sampai
        // batas 15 dtk, lalu pakai pembacaan terbaik. Hanya izin ditolak yang menghentikan pembacaan seketika.
        if (err.code !== err.PERMISSION_DENIED) return;
        settled = true;
        navigator.geolocation.clearWatch(watchId);
        clearTimeout(timer);
        const best = bestReading(readings);
        if (best) resolve(best);
        else reject(new Error("Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi ini."));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: GPS_MAX_WAIT_MS },
    );
  });
  return { done, stop: () => finish() };
}

/** Tingkat akurasi sebagai teks berwarna + glyph (tidak dengan warna saja). Teks di atas putih/#F8F9FA ≥ 4,58:1. */
const ACCURACY_META: Record<AccuracyLevel, { glyph: GlyphShape; className: string }> = {
  good: { glyph: "dot", className: "text-success" },
  fair: { glyph: "triangle", className: "text-warning-ink" },
  poor: { glyph: "square", className: "text-danger" },
};

function AccuracyLine({ accuracy }: { accuracy: number }) {
  const meta = ACCURACY_META[accuracyLevel(accuracy)];
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium", meta.className)}>
      <StatusGlyph shape={meta.glyph} /> {accuracyText(accuracy)}
    </span>
  );
}

export function GpsField({
  value,
  onChange,
}: {
  value: { raw: string; point: LatLng | null };
  onChange: (v: { raw: string; point: LatLng | null }) => void;
}) {
  const [session, setSession] = useState<GpsSession | null>(null);
  const [live, setLive] = useState<GpsReading | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = session !== null;
  const current = useRef<GpsSession | null>(null);
  // Halaman ditinggalkan saat membaca: hentikan watchPosition
  useEffect(() => () => current.current?.stop(), []);

  async function capture() {
    setError(null);
    setLive(null);
    const s = startGps(setLive);
    current.current = s;
    setSession(s);
    try {
      const r = await s.done;
      setAccuracy(r.accuracy);
      onChange({ raw: formatCoordinate({ lat: r.lat, lng: r.lng }), point: { lat: r.lat, lng: r.lng } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal membaca GPS");
    } finally {
      current.current = null;
      setSession(null);
      setLive(null);
    }
  }

  const level = accuracy === null ? null : accuracyLevel(accuracy);
  return (
    <div className="space-y-3">
      {value.point ? (
        <div className="rounded-control border border-outline bg-surface-raised p-3">
          <p className="font-mono text-base font-semibold text-ink">{formatCoordinate(value.point, 6)}</p>
          {accuracy !== null && (
            <p className="mt-1 text-base">
              <AccuracyLine accuracy={accuracy} />
            </p>
          )}
          {level === "poor" && <p className="mt-1 text-sm text-ink">Akurasi rendah: pindah ke tempat terbuka lalu tekan Ambil ulang.</p>}
        </div>
      ) : (
        !busy && <p className="text-base text-ink-muted">Belum ada titik lokasi.</p>
      )}

      {/* Akurasi selama membaca diumumkan sopan; target ±15 m membuat pembacaan berhenti sendiri */}
      <div aria-live="polite" className="text-base text-ink">
        {busy && (
          <div className="space-y-1 rounded-control bg-surface-raised p-3">
            <p className="flex items-center gap-2 font-medium">
              <Spinner className="size-5" decorative /> {live ? "Akurasi membaik…" : "Mencari sinyal GPS…"}
            </p>
            {live && (
              <p>
                Sekarang <AccuracyLine accuracy={live.accuracy} />
              </p>
            )}
            <p className="text-sm text-ink-soft">Berhenti sendiri bila akurasi ±{GPS_GOOD_M} m atau setelah 15 detik.</p>
          </div>
        )}
      </div>

      {busy ? (
        <button type="button" onClick={() => session?.stop()} disabled={!live} className={cn(BIG_OUTLINE, "w-full")}>
          <Crosshair className="size-5" aria-hidden /> Pakai titik sekarang
        </button>
      ) : (
        <button type="button" onClick={() => void capture()} className={cn(BIG_OUTLINE, "w-full")}>
          {value.point ? <RefreshCw className="size-5" aria-hidden /> : <Crosshair className="size-5" aria-hidden />}
          {value.point ? "Ambil ulang" : "Ambil lokasi GPS"}
        </button>
      )}
      {error && (
        <p role="alert" className="flex items-start gap-2 text-base text-danger">
          <StatusGlyph shape="square" className="mt-[7px]" /> {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SN ONT
// ---------------------------------------------------------------------------

export function SnField({ id, value, onChange, error, describedBy }: { id: string; value: string; onChange: (v: string) => void; error?: string; describedBy?: string }) {
  const [scanning, setScanning] = useState(false);
  const canScan = scanBackend() !== null;
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          maxLength={12}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          placeholder="ZTEG00000001"
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={describedBy}
          // Huruf besar dan spasi lebar sengaja: SN tercetak kapital di label ONT, dan 0/O serta 1/I harus beda (R-06)
          className={cn(BIG_INPUT, "min-w-0 font-mono uppercase tracking-wider")}
        />
        {canScan && (
          <button type="button" onClick={() => setScanning(true)} className={cn(BIG_OUTLINE, "shrink-0 px-4")} aria-label="Pindai barcode SN">
            <ScanLine className="size-5" aria-hidden /> Pindai
          </button>
        )}
      </div>
      {scanning && (
        <BarcodeScanner
          onClose={() => setScanning(false)}
          onResult={(sn) => {
            setScanning(false);
            onChange(sn);
            toast.success(`SN terbaca: ${sn}`);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Material
// ---------------------------------------------------------------------------

/** Keadaan daftar pilihan (barang, model ONT, akun kas) yang dimuat sekali lalu disimpan di cache. */
export type OptionsState = "loading" | "error" | "ready";

const STEPPER = "inline-flex size-12 shrink-0 items-center justify-center rounded-control border border-outline-strong bg-surface text-ink transition-colors hover:bg-surface-raised active:bg-surface-sunken";

export function MaterialsEditor({
  value,
  onChange,
  options,
  optionsState,
}: {
  value: MaterialDraft[];
  onChange: (v: MaterialDraft[]) => void;
  options: WoOptions | undefined;
  optionsState: OptionsState;
}) {
  const items = options?.items ?? [];
  const setRow = (i: number, patch: Partial<MaterialDraft>) => onChange(value.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const step = (i: number, delta: number) => {
    const cur = Number((value[i]?.qty ?? "0").replace(",", ".")) || 0;
    setRow(i, { qty: String(Math.max(0, cur + delta)) });
  };
  const baseId = useId();
  return (
    <div className="space-y-3">
      {value.map((m, i) => (
        <div key={i} className="space-y-2 rounded-control border border-outline bg-surface-raised p-3">
          {/* Label terlihat di tiap baris (R-39): nama kolom tidak hanya aria-label, placeholder bukan label */}
          <label htmlFor={`${baseId}-barang-${i}`} className="block text-base font-medium text-ink">
            Barang
          </label>
          <div className="flex gap-2">
            <Select id={`${baseId}-barang-${i}`} className={cn(BIG_INPUT, "min-w-0")} value={m.itemId} onChange={(e) => setRow(i, { itemId: e.target.value })}>
              <option value="">{optionsState === "loading" ? "Memuat daftar…" : "Pilih barang"}</option>
              {items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.name} ({it.unit})
                </option>
              ))}
            </Select>
            <button
              type="button"
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              aria-label={`Hapus baris ${i + 1}`}
              className={cn(STEPPER, "text-danger hover:text-danger-strong")}
            >
              <Trash2 className="size-5" aria-hidden />
            </button>
          </div>
          <label htmlFor={`${baseId}-jumlah-${i}`} className="block text-base font-medium text-ink">
            Jumlah
          </label>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => step(i, -1)} aria-label="Kurangi" className={STEPPER}>
              <Minus className="size-5" aria-hidden />
            </button>
            <Input id={`${baseId}-jumlah-${i}`} inputMode="decimal" className={cn(BIG_INPUT, "text-center tabular-nums")} value={m.qty} onChange={(e) => setRow(i, { qty: e.target.value })} />
            <button type="button" onClick={() => step(i, 1)} aria-label="Tambah" className={STEPPER}>
              <Plus className="size-5" aria-hidden />
            </button>
          </div>
        </div>
      ))}
      {value.length < WO_MAX_MATERIAL_LINES && (
        <button type="button" onClick={() => onChange([...value, { itemId: "", qty: "1" }])} className={`${BIG_OUTLINE} w-full`}>
          <Plus className="size-5" aria-hidden /> Tambah material
        </button>
      )}
      {optionsState === "ready" && items.length === 0 && <p className="text-sm text-ink-muted">Inventaris belum berisi barang. Minta admin menambahkannya.</p>}
      {optionsState === "error" && items.length === 0 && <p className="text-sm text-ink-muted">Daftar barang belum termuat (butuh sinyal sekali). Tekan Coba lagi di atas.</p>}
    </div>
  );
}
