/** Input redaman (dBm) untuk HP: papan angka desimal tidak punya tanda minus, jadi disediakan tombol ± di sampingnya. */
import { cn } from "../../lib/utils";
import { Input } from "../../components/ui";
import { toggleSign } from "../../pwa/number-input";
import { BIG_INPUT } from "./ui";

export function DbmInput({
  id,
  value,
  onChange,
  compact = false,
  label,
  error,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  compact?: boolean;
  label?: string;
  error?: boolean;
}) {
  return (
    <div className="flex gap-1.5">
      <button
        type="button"
        onClick={() => onChange(toggleSign(value))}
        aria-label={label ? `Ganti tanda positif/negatif ${label}` : "Ganti tanda positif/negatif"}
        className={cn("shrink-0 rounded-xl border border-slate-300 bg-white font-bold text-slate-700 active:bg-slate-100", compact ? "w-9 text-sm" : "w-12 text-lg")}
      >
        ±
      </button>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={compact ? "-20" : "-20.5"}
        aria-label={label}
        aria-invalid={error}
        className={cn(BIG_INPUT, compact && "px-1.5 text-center text-sm")}
      />
    </div>
  );
}
