/**
 * Input redaman (dBm) untuk HP. Papan angka desimal di banyak HP tidak punya tanda minus, jadi ada tombol ±
 * 48px di sampingnya. Teks 16px (Q1a, juga mencegah iOS memperbesar halaman saat fokus) dan satuan "dBm"
 * tertulis di dalam kotak supaya angka tidak terbaca sebagai satuan lain.
 *
 * inputMode "decimal", bukan "numeric": nilai redaman berkoma (mis. -20.5), dan papan "numeric" di iPhone
 * tidak punya tombol koma/titik sama sekali (R-31).
 */
import { cn } from "../../lib/utils";
import { Input } from "../../components/ui";
import { toggleSign } from "../../pwa/number-input";

export function DbmInput({
  id,
  value,
  onChange,
  label,
  error,
  describedBy,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  /** Nama untuk tombol ± (mis. "port 3"); nama isian sendiri datang dari <label for>. */
  label?: string;
  error?: boolean;
  describedBy?: string;
}) {
  return (
    <div className="flex gap-2">
      <button
        type="button"
        onClick={() => onChange(toggleSign(value))}
        aria-label={label ? `Ganti tanda plus/minus ${label}` : "Ganti tanda plus/minus"}
        // Radius 12px sama dengan kotak isian yang ditempelinya; tepi #858D9C (3,34:1) karena tepi satu-satunya batas
        className="inline-flex size-12 shrink-0 items-center justify-center rounded-control border border-outline-strong bg-surface text-xl font-semibold text-ink transition-colors hover:bg-surface-raised active:bg-surface-sunken"
      >
        ±
      </button>
      <div className="relative min-w-0 flex-1">
        <Input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="next"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="-20.5"
          aria-invalid={error || undefined}
          aria-describedby={describedBy}
          className={cn("h-12 pr-14 text-base tabular-nums")}
        />
        {/* Satuan hanya tampilan: label isian sudah menyebut "(dBm)" */}
        <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-base text-ink-muted">
          dBm
        </span>
      </div>
    </div>
  );
}
