/**
 * Kotak konfirmasi dan isian alasan milik aplikasi (pengganti kotak bawaan browser).
 * Dipasang sekali lewat <ConfirmProvider>, dipakai lewat useConfirm():
 *
 *   const { confirm, prompt } = useConfirm();
 *   if (!(await confirm({ title: "Hapus supplier?", destructive: true }))) return;
 *   const reason = await prompt({ title: "Batalkan RAB", label: "Alasan", required: true }); // null = dibatalkan
 *
 * Dibangun di atas <Dialog> (elemen <dialog> asli): fokus terkunci di dalam kotak, Esc membatalkan,
 * klik latar membatalkan, Enter menyetujui. Pemanggilan beruntun diantre satu per satu.
 * Konfirmasi merusak (destructive) memfokuskan "Batal" lebih dulu, jadi Enter tidak langsung menghapus.
 * Beri setiap konfirmasi merusak confirmLabel yang spesifik (mis. "Hapus supplier"), bukan "Ya, lanjutkan".
 */
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { Field, Input } from "./form";
import { ModeChip } from "./mode-chip";

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Teks tombol setuju; bawaan "Ya, lanjutkan". */
  confirmLabel?: string;
  /** Tombol setuju berwarna merah (hapus, batalkan, tindakan yang tak bisa dibalik). Fokus awal ke "Batal". */
  destructive?: boolean;
  /**
   * Mode perangkat untuk aksi yang menulis ke OLT/router: chip mode tampil di samping tombol setuju dan
   * label tombol diberi akhiran "(LIVE)" bila perangkat diubah sungguhan.
   */
  mode?: { live: boolean; device: string };
}

/** Label tombol setuju dengan akhiran LIVE bila perlu. Murni (diuji). */
export function confirmButtonLabel(opts: Pick<ConfirmOptions, "confirmLabel" | "mode">): string {
  const base = opts.confirmLabel ?? DEFAULT_CONFIRM_LABEL;
  return opts.mode?.live ? `${base} (LIVE)` : base;
}

/** Tombol yang difokus saat kotak terbuka. Murni (diuji). */
export function initialFocusTarget(item: DialogItem): "input" | "cancel" | "confirm" {
  if (item.kind === "prompt") return "input";
  return item.opts.destructive === true ? "cancel" : "confirm";
}

export interface PromptOptions {
  title: string;
  message?: string;
  label: string;
  placeholder?: string;
  /** Wajib diisi (setelah dipangkas spasi); bawaan false. */
  required?: boolean;
  initialValue?: string;
  confirmLabel?: string;
}

export interface ConfirmApi {
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /** Mengembalikan teks yang sudah dipangkas, atau null bila dibatalkan. */
  prompt(opts: PromptOptions): Promise<string | null>;
}

export const DEFAULT_CONFIRM_LABEL = "Ya, lanjutkan";
export const CANCEL_LABEL = "Batal";
export const REQUIRED_MESSAGE = "Wajib diisi.";

/** Validasi isian prompt: pesan galat, atau null bila boleh dilanjutkan. Murni (diuji). */
export function validatePromptValue(value: string, required: boolean | undefined): string | null {
  if (required && value.trim() === "") return REQUIRED_MESSAGE;
  return null;
}

export type DialogItem =
  | { id: number; kind: "confirm"; opts: ConfirmOptions; resolve: (v: boolean) => void }
  | { id: number; kind: "prompt"; opts: PromptOptions; resolve: (v: string | null) => void };

export interface DialogController {
  api: ConfirmApi;
  /** Selesaikan kotak yang sedang tampil lalu tampilkan antrean berikutnya (atau tutup). */
  settle(item: DialogItem, value: boolean | string | null): void;
}

/**
 * Antrean kotak dialog, tanpa React supaya bisa diuji: satu kotak tampil pada satu waktu,
 * pemanggilan berikutnya menunggu giliran. show(item) menampilkan kotak, show(null) menutup.
 */
export function createDialogController(show: (item: DialogItem | null) => void): DialogController {
  const waiting: DialogItem[] = [];
  let busy = false;
  let seq = 0;

  function enqueue(make: (id: number) => DialogItem) {
    const next = make(++seq);
    if (busy) {
      waiting.push(next);
      return;
    }
    busy = true;
    show(next);
  }

  return {
    api: {
      confirm: (opts) => new Promise<boolean>((resolve) => enqueue((id) => ({ id, kind: "confirm", opts, resolve }))),
      prompt: (opts) => new Promise<string | null>((resolve) => enqueue((id) => ({ id, kind: "prompt", opts, resolve }))),
    },
    settle(item, value) {
      if (item.kind === "confirm") item.resolve(value === true);
      else item.resolve(typeof value === "string" ? value : null);
      const next = waiting.shift();
      if (next) {
        show(next);
      } else {
        busy = false;
        show(null);
      }
    },
  };
}

const ConfirmContext = createContext<ConfirmApi | null>(null);

export function useConfirm(): ConfirmApi {
  const api = useContext(ConfirmContext);
  if (!api) throw new Error("useConfirm harus dipakai di dalam <ConfirmProvider>");
  return api;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [item, setItem] = useState<DialogItem | null>(null);
  const [open, setOpen] = useState(false);
  const controller = useRef<DialogController | null>(null);
  controller.current ??= createDialogController((next) => {
    // Isi kotak terakhir tetap dirender saat menutup supaya <dialog> bisa dikembalikan fokusnya oleh browser
    if (next) setItem(next);
    setOpen(next !== null);
  });
  const api = controller.current.api;
  const settle = controller.current.settle;

  return (
    <ConfirmContext.Provider value={api}>
      {children}
      {item && <ConfirmView key={item.id} item={item} open={open} onSettle={settle} />}
    </ConfirmContext.Provider>
  );
}

function ConfirmView({ item, open, onSettle }: { item: DialogItem; open: boolean; onSettle: DialogController["settle"] }) {
  const formId = useId();
  const settled = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(item.kind === "prompt" ? (item.opts.initialValue ?? "") : "");
  const [error, setError] = useState<string | null>(null);

  function finish(result: boolean | string | null) {
    // <Dialog> memanggil onClose lagi saat ditutup lewat kode; jangan menyelesaikan dua kali
    if (settled.current) return;
    settled.current = true;
    onSettle(item, result);
  }

  // Efek anak (Dialog.showModal) jalan lebih dulu; fokus awal dipindah ke isian, "Batal" (konfirmasi
  // merusak), atau tombol setuju
  useEffect(() => {
    if (!open) return;
    const target = initialFocusTarget(item);
    (target === "input" ? inputRef.current : target === "cancel" ? cancelRef.current : confirmRef.current)?.focus();
  }, [open, item]);

  function submit() {
    if (item.kind === "prompt") {
      const problem = validatePromptValue(value, item.opts.required);
      if (problem) {
        setError(problem);
        inputRef.current?.focus();
        return;
      }
      finish(value.trim());
    } else {
      finish(true);
    }
  }

  const opts = item.opts;
  const destructive = item.kind === "confirm" && item.opts.destructive === true;
  const mode = item.kind === "confirm" ? item.opts.mode : undefined;
  const message = opts.message ? <p className="whitespace-pre-line text-sm text-ink-soft">{opts.message}</p> : null;

  return (
    <Dialog
      open={open}
      dismissOnBackdrop
      onClose={() => finish(item.kind === "confirm" ? false : null)}
      title={opts.title}
      footer={
        <>
          <Button ref={cancelRef} variant="outline" onClick={() => finish(item.kind === "confirm" ? false : null)}>
            {CANCEL_LABEL}
          </Button>
          <Button ref={confirmRef} type="submit" form={formId} variant={destructive || mode?.live ? "danger" : "primary"}>
            {item.kind === "confirm" ? confirmButtonLabel(item.opts) : (opts.confirmLabel ?? DEFAULT_CONFIRM_LABEL)}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {message}
        {mode && (
          // Chip mode di badan yang buram (tidak langsung di atas kaca), sejajar kanan dengan tombol setuju
          <div className="flex justify-end">
            <ModeChip mode={mode.live ? "live" : "dry_run"} device={mode.device} />
          </div>
        )}
        {item.kind === "prompt" && (
          <Field label={item.opts.label} error={error ?? undefined}>
            {(id) => (
              <Input
                id={id}
                ref={inputRef}
                value={value}
                placeholder={item.opts.placeholder}
                aria-invalid={error ? true : undefined}
                autoComplete="off"
                onChange={(e) => {
                  setValue(e.target.value);
                  if (error) setError(null);
                }}
              />
            )}
          </Field>
        )}
      </form>
    </Dialog>
  );
}
