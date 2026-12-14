import { DEFAULT_CYCLE_DAYS, firstDueDate } from "./billing";
import { addDays, compareDates, diffDays, type LocalDate } from "./dates";

/**
 * Aturan status layanan (subscription) pelanggan.
 *
 *   pending_install ──► active ◄──► isolated
 *          │              │  ▲         │
 *          │              ▼  │         │
 *          │           suspended ◄─────┤
 *          │              │            │
 *          └──────────────┴──► terminated (final)
 *
 * - terminated bersifat final: port ODP & username PPPoE dilepas (unique index hanya untuk layanan
 *   yang belum berhenti), tetapi ID pelanggan TIDAK pernah diterbitkan ulang.
 * - Layanan yang sudah berhenti tidak bisa dihidupkan lagi; buat layanan baru.
 */
export const SUBSCRIPTION_STATUSES = ["pending_install", "active", "isolated", "suspended", "terminated"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  pending_install: "Menunggu pasang",
  active: "Aktif",
  isolated: "Isolir",
  suspended: "Ditangguhkan",
  terminated: "Berhenti",
};

const TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  // Batal pasang dicatat sebagai berhenti (port langsung bebas lagi)
  pending_install: ["active", "terminated"],
  active: ["isolated", "suspended", "terminated"],
  // Buka isolir manual (mis. janji bayar); pembayaran di kasir juga membuka isolir
  isolated: ["active", "suspended", "terminated"],
  suspended: ["active", "terminated"],
  terminated: [],
};

/** Layanan "hidup" = belum berhenti (masih memegang port ODP & username PPPoE). */
export function isLiveSubscription(status: SubscriptionStatus): boolean {
  return status !== "terminated";
}

export function allowedStatusTransitions(from: SubscriptionStatus): SubscriptionStatus[] {
  return [...TRANSITIONS[from]];
}

export function canTransitionStatus(from: SubscriptionStatus, to: SubscriptionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

// ---------------------------------------------------------------------------
// Aktivasi (PSB selesai)
// ---------------------------------------------------------------------------

export interface ActivationInput {
  /** Tanggal hari ini (Asia/Jakarta). */
  today: LocalDate;
  now: Date;
  isFasum: boolean;
  /** Tanggal pasang. Default: hari ini. Tidak boleh di masa depan. */
  psbDate?: LocalDate | null;
  /** Jatuh tempo pertama. Default: hari aktivasi + siklus (validasiWorkOrderPSB). Fasum: selalu kosong. */
  nextDueDate?: LocalDate | null;
  cycleDays?: number;
}

export interface ActivationPlan {
  psbDate: LocalDate;
  activatedAt: Date;
  nextDueDate: LocalDate | null;
}

export function planActivation(input: ActivationInput): ActivationPlan {
  const psbDate = input.psbDate ?? input.today;
  if (compareDates(psbDate, input.today) > 0) throw new Error("Tanggal PSB tidak boleh di masa depan");
  let nextDueDate: LocalDate | null = null;
  if (!input.isFasum) {
    nextDueDate = input.nextDueDate ?? firstDueDate(input.today, input.cycleDays ?? DEFAULT_CYCLE_DAYS);
    if (compareDates(nextDueDate, psbDate) <= 0) throw new Error("Jatuh tempo harus setelah tanggal PSB");
  }
  return { psbDate, activatedAt: input.now, nextDueDate };
}

// ---------------------------------------------------------------------------
// Perubahan status
// ---------------------------------------------------------------------------

export interface StatusChangeInput {
  from: SubscriptionStatus;
  to: SubscriptionStatus;
  today: LocalDate;
  now: Date;
  isFasum: boolean;
  /** Jatuh tempo layanan saat ini (sudah termasuk perubahan fasum di permintaan yang sama). */
  nextDueDate: LocalDate | null;
  /** Wajib saat berhenti (terminated). */
  reason?: string | null;
  /**
   * pending_install -> active: tanggal PSB & jatuh tempo pertama.
   * Aktif kembali tanpa jatuh tempo (non-fasum): nextDueDate & cycleDays dipakai untuk jatuh tempo baru.
   */
  activation?: { psbDate?: LocalDate | null; nextDueDate?: LocalDate | null; cycleDays?: number };
}

export interface StatusChangePlan {
  status: SubscriptionStatus;
  /** Kolom lain yang ikut berubah. */
  changes: {
    terminatedAt?: Date;
    terminationReason?: string;
    isolatedSince?: LocalDate | null;
    psbDate?: LocalDate;
    activatedAt?: Date;
    nextDueDate?: LocalDate | null;
  };
  /** Riwayat isolir yang perlu dicatat. Perubahan status manual TIDAK menyentuh perangkat (MikroTik). */
  isolationEvent: { action: "isolate" | "restore" } | null;
}

const label = (s: SubscriptionStatus) => SUBSCRIPTION_STATUS_LABELS[s];

/** Rencanakan perubahan status. Melempar Error berbahasa Indonesia bila transisi tidak sah. */
export function planStatusChange(input: StatusChangeInput): StatusChangePlan {
  const { from, to } = input;
  if (from === to) throw new Error(`Status layanan sudah ${label(to)}`);
  if (!canTransitionStatus(from, to)) {
    if (from === "terminated") throw new Error("Layanan yang sudah berhenti tidak bisa diubah lagi. Buat layanan baru bila pelanggan berlangganan kembali.");
    throw new Error(`Status tidak bisa diubah dari ${label(from)} ke ${label(to)}`);
  }

  const plan: StatusChangePlan = { status: to, changes: {}, isolationEvent: null };
  // isolatedSince hanya terisi selama status Isolir. Keluar dari Isolir ke status apa pun selalu
  // mengosongkannya, supaya tanggal lama tidak tampil di layanan aktif dan tidak terbawa ke isolir berikutnya.
  if (from === "isolated") {
    plan.changes.isolatedSince = null;
    // Ke Aktif / Ditangguhkan = masa isolir selesai (riwayat isolir ditutup). Berhenti tidak dicatat
    // sebagai buka isolir: layanan berakhir dalam keadaan terisolir.
    if (to !== "terminated") plan.isolationEvent = { action: "restore" };
  }
  switch (to) {
    case "terminated": {
      const reason = input.reason?.trim();
      if (!reason) throw new Error("Alasan berhenti wajib diisi");
      Object.assign(plan.changes, { terminatedAt: input.now, terminationReason: reason });
      break;
    }
    case "isolated":
      // Hanya bisa dari Aktif: tanggal mulai isolir selalu hari ini, bukan sisa tanggal isolir lama
      plan.changes.isolatedSince = input.today;
      plan.isolationEvent = { action: "isolate" };
      break;
    case "active":
      if (from === "pending_install") {
        const a = planActivation({
          today: input.today,
          now: input.now,
          isFasum: input.isFasum,
          psbDate: input.activation?.psbDate,
          nextDueDate: input.activation?.nextDueDate,
          cycleDays: input.activation?.cycleDays,
        });
        Object.assign(plan.changes, { psbDate: a.psbDate, activatedAt: a.activatedAt, nextDueDate: a.nextDueDate });
      } else if (!input.isFasum && !input.nextDueDate) {
        // Layanan ditagih (non-fasum) wajib punya jatuh tempo, mis. fasum dimatikan saat ditangguhkan
        const cycleDays = input.activation?.cycleDays ?? DEFAULT_CYCLE_DAYS;
        plan.changes.nextDueDate = input.activation?.nextDueDate ?? firstDueDate(input.today, cycleDays);
      }
      break;
    case "suspended":
    case "pending_install":
      break;
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Jatuh tempo untuk tampilan & filter daftar pelanggan
// ---------------------------------------------------------------------------

/** "Segera jatuh tempo" = dalam N hari ke depan (H-1..H-3). */
export const DUE_SOON_DAYS = 3;

/**
 * none    = tidak ditagih saat ini (menunggu pasang, ditangguhkan, berhenti, atau tanpa tanggal)
 * fasum   = fasilitas umum, tanpa jatuh tempo
 * overdue = jatuh tempo <= hari ini (sama dengan status ISOLIR di sheet: Expired <= TODAY)
 * soon    = jatuh tempo dalam DUE_SOON_DAYS hari
 * ok      = masih lama
 */
export type DueState = "none" | "fasum" | "overdue" | "soon" | "ok";

export interface DueStateInput {
  status: SubscriptionStatus;
  isFasum: boolean;
  nextDueDate: LocalDate | null;
  today: LocalDate;
  soonDays?: number;
}

/** Status yang ditagih (dipakai juga oleh filter SQL daftar pelanggan). */
export const BILLED_STATUSES: readonly SubscriptionStatus[] = ["active", "isolated"];

export function subscriptionDueState(input: DueStateInput): DueState {
  if (!BILLED_STATUSES.includes(input.status)) return "none";
  if (input.isFasum) return "fasum";
  if (!input.nextDueDate) return "none";
  const daysLeft = diffDays(input.today, input.nextDueDate);
  if (daysLeft <= 0) return "overdue";
  if (daysLeft <= (input.soonDays ?? DUE_SOON_DAYS)) return "soon";
  return "ok";
}

/** Batas tanggal untuk filter "segera jatuh tempo": (today, today + soonDays]. */
export function dueSoonUntil(today: LocalDate, soonDays = DUE_SOON_DAYS): LocalDate {
  return addDays(today, soonDays);
}

// ---------------------------------------------------------------------------
// Layanan utama pelanggan & username PPPoE
// ---------------------------------------------------------------------------

/**
 * Layanan utama = layanan hidup yang paling awal dibuat; bila semua sudah berhenti, yang paling awal.
 * Sama dengan urutan SQL di daftar pelanggan & peta.
 */
export function pickMainSubscription<T extends { status: SubscriptionStatus; createdAt: Date | string }>(subs: readonly T[]): T | null {
  const time = (s: T) => new Date(s.createdAt).getTime();
  const sorted = [...subs].sort((a, b) => {
    const live = Number(isLiveSubscription(b.status)) - Number(isLiveSubscription(a.status));
    return live !== 0 ? live : time(a) - time(b);
  });
  return sorted[0] ?? null;
}

/**
 * Username PPPoE / ID pelanggan manual: tanpa spasi (dipakai sebagai nama secret MikroTik
 * dan deskripsi ONU di OLT). Huruf, angka, titik, garis bawah, minus, @; diawali huruf/angka.
 */
export const PPPOE_USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;

export function isValidPppoeUsername(username: string): boolean {
  return PPPOE_USERNAME_PATTERN.test(username);
}

/**
 * Username default layanan tambahan: "<ID>-2", "<ID>-3", ... (layanan pertama memakai ID pelanggan).
 * `isTaken` memeriksa username layanan yang masih hidup.
 */
export async function nextPppoeUsername(
  customerCode: string,
  isTaken: (username: string) => boolean | Promise<boolean>,
  maxTries = 50,
): Promise<string> {
  if (!(await isTaken(customerCode))) return customerCode;
  for (let n = 2; n <= maxTries + 1; n++) {
    const candidate = `${customerCode}-${n}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  throw new Error(`Tidak menemukan username PPPoE kosong untuk ${customerCode}`);
}
