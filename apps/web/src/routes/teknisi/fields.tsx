/** Isian form teknisi khusus HP: foto kamera (offline), GPS dengan akurasi, SN dengan pemindai, material. */
import { formatCoordinate, WO_MAX_MATERIAL_LINES, WO_MAX_PHOTOS_PER_FIELD, type AttachmentKind } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Camera, Crosshair, Image as ImageIcon, Minus, Plus, RefreshCw, ScanLine, Trash2, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { Input, Select, Spinner } from "../../components/ui";
import { cn } from "../../lib/utils";
import { compressPhoto, storeLocalPhoto } from "../../pwa/capture";
import { accuracyLevel, accuracyText, bestReading, isGoodEnough, type GpsReading } from "../../pwa/gps";
import { enqueueAndFlush, useOutboxItems } from "../../pwa/hooks";
import { photoStore } from "../../pwa/local-store";
import { isLocalRef, localIdOf } from "../../pwa/outbox";
import { outbox } from "../../pwa/runtime";
import { supportsBarcodeScan } from "../../pwa/scan";
import type { LatLng, WoOptions } from "../../lib/types";
import type { MaterialDraft } from "../work-orders/submission-form";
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

  async function remove(ref: string) {
    if (isLocalRef(ref)) {
      const pending = uploadState(ref);
      if (pending) await outbox.discard(pending.id);
      await photoStore.delete(localIdOf(ref)).catch(() => undefined);
    }
    onChange(value.filter((x) => x !== ref));
  }

  return (
    <div className="space-y-3">
      {value.length > 0 && (
        <ul className="grid grid-cols-3 gap-2">
          {value.map((ref, i) => {
            const src = isLocalRef(ref) ? previews.get(ref) : remote.data?.find((a) => a.id === ref)?.fileUrl;
            const up = uploadState(ref);
            return (
              <li key={ref} className="relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                {src ? <img src={src} alt={`Foto ${i + 1}`} className="size-full object-cover" /> : <span className="flex size-full items-center justify-center text-xs text-slate-400">foto {i + 1}</span>}
                {isLocalRef(ref) && (
                  <span
                    className={cn(
                      "absolute inset-x-0 bottom-0 px-1 py-0.5 text-center text-[11px] font-medium text-white",
                      up?.status === "pending" ? "bg-amber-600/90" : up || !src ? "bg-red-600/90" : "bg-green-700/90",
                    )}
                  >
                    {up ? (up.status === "pending" ? "Menunggu sinyal" : "Gagal unggah") : src ? "Terkirim" : "Foto hilang"}
                  </span>
                )}
                <button type="button" onClick={() => void remove(ref)} aria-label={`Hapus foto ${i + 1}`} className="absolute right-1 top-1 rounded-full bg-black/60 p-1.5 text-white">
                  <X className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => cameraRef.current?.click()} disabled={busy || value.length >= max} className={BIG_OUTLINE}>
          {busy ? <Spinner className="size-5" /> : <Camera className="size-5" aria-hidden />} Ambil foto
        </button>
        <button type="button" onClick={() => galleryRef.current?.click()} disabled={busy || value.length >= max} className={BIG_OUTLINE}>
          <ImageIcon className="size-5" aria-hidden /> Galeri
        </button>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={addFiles} />
      <input ref={galleryRef} type="file" accept="image/*" multiple className="hidden" onChange={addFiles} />
      <p className="text-xs text-slate-500">
        {value.length}/{max} foto. Foto diperkecil otomatis dan dikirim di latar belakang, juga saat sinyal lemah.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// GPS
// ---------------------------------------------------------------------------

const GPS_MAX_WAIT_MS = 15_000;

/** Ambil titik GPS terbaik dalam ±15 dtk (berhenti lebih awal bila akurasi ≤ 15 m). */
function readGps(): Promise<GpsReading> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Browser tidak mendukung GPS"));
      return;
    }
    const readings: GpsReading[] = [];
    let watchId = 0;
    const finish = () => {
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
        if (isGoodEnough(r)) finish();
      },
      (err) => {
        navigator.geolocation.clearWatch(watchId);
        clearTimeout(timer);
        const best = bestReading(readings);
        if (best) resolve(best);
        else reject(new Error(err.code === err.PERMISSION_DENIED ? "Izin lokasi ditolak. Aktifkan izin lokasi untuk aplikasi ini." : `Gagal membaca GPS: ${err.message}`));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: GPS_MAX_WAIT_MS },
    );
  });
}

export function GpsField({
  value,
  onChange,
}: {
  value: { raw: string; point: LatLng | null };
  onChange: (v: { raw: string; point: LatLng | null }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function capture() {
    setBusy(true);
    setError(null);
    try {
      const r = await readGps();
      setAccuracy(r.accuracy);
      onChange({ raw: formatCoordinate({ lat: r.lat, lng: r.lng }), point: { lat: r.lat, lng: r.lng } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal membaca GPS");
    } finally {
      setBusy(false);
    }
  }

  const level = accuracy === null ? null : accuracyLevel(accuracy);
  return (
    <div className="space-y-2">
      {value.point ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="font-mono text-base font-semibold text-slate-900">{formatCoordinate(value.point, 6)}</p>
          {accuracy !== null && (
            <p className={cn("mt-0.5 text-sm font-medium", level === "good" ? "text-green-700" : level === "fair" ? "text-amber-700" : "text-red-700")}>{accuracyText(accuracy)}</p>
          )}
          {level === "poor" && <p className="text-xs text-red-700">Akurasi rendah: pindah ke tempat terbuka lalu tekan Ambil ulang.</p>}
        </div>
      ) : (
        <p className="text-sm text-slate-500">Belum ada titik lokasi.</p>
      )}
      <button type="button" onClick={() => void capture()} disabled={busy} className={`${BIG_OUTLINE} w-full`}>
        {busy ? <Spinner className="size-5" /> : value.point ? <RefreshCw className="size-5" aria-hidden /> : <Crosshair className="size-5" aria-hidden />}
        {busy ? "Membaca GPS…" : value.point ? "Ambil ulang" : "Ambil lokasi GPS"}
      </button>
      {error && (
        <p className="flex gap-1.5 text-sm text-red-700">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SN ONT
// ---------------------------------------------------------------------------

export function SnField({ id, value, onChange, error }: { id: string; value: string; onChange: (v: string) => void; error?: string }) {
  const [scanning, setScanning] = useState(false);
  const canScan = supportsBarcodeScan();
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
          aria-invalid={Boolean(error)}
          className={cn(BIG_INPUT, "font-mono uppercase tracking-wider")}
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

export function MaterialsEditor({ value, onChange, options }: { value: MaterialDraft[]; onChange: (v: MaterialDraft[]) => void; options: WoOptions | undefined }) {
  const items = options?.items ?? [];
  const setRow = (i: number, patch: Partial<MaterialDraft>) => onChange(value.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const step = (i: number, delta: number) => {
    const cur = Number((value[i]?.qty ?? "0").replace(",", ".")) || 0;
    setRow(i, { qty: String(Math.max(0, cur + delta)) });
  };
  return (
    <div className="space-y-3">
      {value.map((m, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex gap-2">
            <Select aria-label="Barang" className={BIG_INPUT} value={m.itemId} onChange={(e) => setRow(i, { itemId: e.target.value })}>
              <option value="">— pilih barang —</option>
              {items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.name} ({it.unit})
                </option>
              ))}
            </Select>
            <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Hapus baris" className="shrink-0 rounded-xl border border-red-200 px-3 text-red-600">
              <Trash2 className="size-5" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => step(i, -1)} aria-label="Kurangi" className="flex size-12 items-center justify-center rounded-xl border border-slate-300 bg-white">
              <Minus className="size-5" />
            </button>
            <Input aria-label="Jumlah" inputMode="decimal" className={cn(BIG_INPUT, "text-center")} value={m.qty} onChange={(e) => setRow(i, { qty: e.target.value })} placeholder="Jumlah" />
            <button type="button" onClick={() => step(i, 1)} aria-label="Tambah" className="flex size-12 items-center justify-center rounded-xl border border-slate-300 bg-white">
              <Plus className="size-5" />
            </button>
          </div>
        </div>
      ))}
      {value.length < WO_MAX_MATERIAL_LINES && (
        <button type="button" onClick={() => onChange([...value, { itemId: "", qty: "1" }])} className={`${BIG_OUTLINE} w-full`}>
          <Plus className="size-5" aria-hidden /> Tambah material
        </button>
      )}
      {items.length === 0 && <p className="text-xs text-slate-500">Daftar barang belum termuat (butuh sinyal sekali) atau inventaris masih kosong.</p>}
    </div>
  );
}
