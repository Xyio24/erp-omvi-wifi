/**
 * Langkah-langkah form teknisi (murni): mengelompokkan isian (path seperti "stage1.ontSn") per jenis WO
 * menjadi layar bertahap yang ringkas di HP, plus kemajuan tiap langkah dari checklist core.
 */
import type { WoType } from "@omvi/core";

export interface FormStep {
  id: string;
  title: string;
  paths: string[];
}

interface StepDef {
  id: string;
  title: string;
  match: (path: string) => boolean;
}

const startsWith = (...prefixes: string[]) => (p: string) => prefixes.some((x) => p === x || p.startsWith(`${x}.`));
const oneOf = (...paths: string[]) => (p: string) => paths.includes(p);

const MATERIAL_NOTES: StepDef = { id: "material", title: "Material & catatan", match: oneOf("materials", "notes", "final.notes") };

const INSTALL_STEPS = (withPayment: boolean): StepDef[] => [
  { id: "ont", title: "Registrasi ONT", match: startsWith("stage1") },
  { id: "redaman", title: "Redaman ONU", match: startsWith("stage2") },
  { id: "foto", title: "Foto & pengukuran", match: (p) => p.startsWith("final.") && !p.startsWith("final.firstPayment") && p !== "final.notes" },
  ...(withPayment ? [{ id: "bayar", title: "Pembayaran pertama", match: startsWith("final.firstPayment") }] : []),
  MATERIAL_NOTES,
];

const NODE_STEPS: StepDef[] = [
  { id: "lokasi", title: "Lokasi & kabel", match: oneOf("installLocation", "cableType", "cableLengthM", "parentOdpPortNo") },
  { id: "redaman", title: "Redaman port", match: oneOf("inputPowerDbm", "outputPowerDbm", "personInChargeStaffId") },
  { id: "foto", title: "Foto", match: oneOf("photoInsideIds", "photoFarIds") },
  MATERIAL_NOTES,
];

const SIMPLE_STEPS: StepDef[] = [{ id: "hasil", title: "Hasil pekerjaan", match: (p) => !MATERIAL_NOTES.match(p) }, MATERIAL_NOTES];

const DEFS: Record<WoType, StepDef[]> = {
  psb: INSTALL_STEPS(true),
  relocate: INSTALL_STEPS(false),
  build_rk: NODE_STEPS,
  build_odp: NODE_STEPS,
  open_area: SIMPLE_STEPS,
  gangguan: SIMPLE_STEPS,
  dismantle: SIMPLE_STEPS,
  device_swap: SIMPLE_STEPS,
};

/** Id langkah terakhir (ringkasan + kirim): bukan isian, selalu ada. */
export const REVIEW_STEP_ID = "periksa";

/**
 * Langkah per jenis WO untuk daftar isian (`paths`) yang ada. Isian yang tidak cocok langkah mana pun
 * dimasukkan ke langkah terakhir supaya tidak ada isian yang hilang dari form. Langkah kosong dibuang.
 */
export function buildSteps(type: WoType, paths: readonly string[]): FormStep[] {
  const defs = DEFS[type];
  const steps: FormStep[] = defs.map((d) => ({ id: d.id, title: d.title, paths: [] }));
  for (const path of paths) {
    const i = defs.findIndex((d) => d.match(path));
    steps[i === -1 ? steps.length - 1 : i]!.paths.push(path);
  }
  return steps.filter((s) => s.paths.length > 0);
}

export interface ChecklistLike {
  key: string;
  done: boolean;
}

export interface StepProgress {
  done: number;
  total: number;
  complete: boolean;
}

/** Kemajuan langkah dari checklist wajib: isian opsional tidak dihitung; langkah tanpa isian wajib = selesai. */
export function stepProgress(step: FormStep, checklist: readonly ChecklistLike[]): StepProgress {
  const own = checklist.filter((c) => step.paths.includes(c.key));
  const done = own.filter((c) => c.done).length;
  return { done, total: own.length, complete: done === own.length };
}

/** Indeks langkah pertama yang masih punya isian wajib kosong; -1 bila semua lengkap. */
export function firstIncompleteStep(steps: readonly FormStep[], checklist: readonly ChecklistLike[]): number {
  return steps.findIndex((s) => !stepProgress(s, checklist).complete);
}
