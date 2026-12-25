/**
 * Kontrol form kit. Tepi kontrol #858D9C (3,34:1, WCAG 1.4.11) karena tepi adalah satu-satunya batas isian;
 * teks 16px di layar sentuh (iOS tidak memperbesar halaman saat fokus). Select, checkbox, dan radio tetap
 * elemen bawaan (E2E memakai selectOption/check, dan perilaku bawaan HP paling bisa diandalkan).
 */
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/cn";
import { StatusGlyph } from "./status-tag";

export type ControlSize = "sm" | "md";

export const controlClass =
  "w-full rounded-control border border-outline-strong bg-surface px-3 text-sm text-ink transition-[border-color] placeholder:text-ink-muted hover:border-ink-muted focus:border-primary-strong disabled:bg-surface-sunken disabled:text-ink-muted disabled:hover:border-outline-strong aria-invalid:border-danger pointer-coarse:text-base";

const CONTROL_HEIGHT: Record<ControlSize, string> = {
  md: "h-11",
  sm: "h-9 pointer-coarse:h-11",
};

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** "sm" = 36px di pointer halus (tabel, filter padat); tetap 44px di layar sentuh. */
  controlSize?: ControlSize;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ className, controlSize = "md", ...props }, ref) {
  return <input ref={ref} className={cn(controlClass, CONTROL_HEIGHT[controlSize], className)} {...props} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={cn(controlClass, "min-h-11 py-2.5", className)} {...props} />;
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  controlSize?: ControlSize;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ className, children, controlSize = "md", ...props }, ref) {
  return (
    <select ref={ref} className={cn(controlClass, CONTROL_HEIGHT[controlSize], "pr-8", className)} {...props}>
      {children}
    </select>
  );
});

/**
 * Label + kontrol + petunjuk/galat. children(id, describedBy): describedBy menunjuk ke petunjuk atau galat
 * (argumen kedua opsional, jadi pemakaian lama children(id) tetap jalan). Isian wajib TIDAK diberi tanda di
 * label (E2E mencocokkan label persis); isian opsional menulis "(opsional)" di labelnya.
 */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: (id: string, describedBy: string | undefined) => ReactNode;
  className?: string;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = error ? errorId : hint ? hintId : undefined;
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      {children(id, describedBy)}
      {error ? (
        <p id={errorId} className="flex items-start gap-1.5 text-xs text-danger">
          <StatusGlyph shape="square" className="mt-[3px]" /> <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const CHOICE_ROW = "inline-flex min-h-6 items-center gap-2 text-sm text-ink pointer-coarse:min-h-11 has-disabled:text-ink-muted";
const CHOICE_INPUT = "size-5 shrink-0 accent-primary-strong disabled:opacity-50";

export function Checkbox({ label, className, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={CHOICE_ROW}>
      <input type="checkbox" className={cn(CHOICE_INPUT, "rounded-chip", className)} {...props} />
      {label}
    </label>
  );
}

export function Radio({ label, className, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={CHOICE_ROW}>
      <input type="radio" className={cn(CHOICE_INPUT, className)} {...props} />
      {label}
    </label>
  );
}
