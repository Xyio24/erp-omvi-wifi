/**
 * Rahasia untuk pustaka impor: dibangun dari server (kunci enkripsi dan Password PPPoE bersama di Pengaturan),
 * tidak pernah dari pengguna menu. Nilai password tidak pernah dicetak, dicatat, atau masuk laporan.
 */
import type { SheetImportStep } from "@omvi/core";
import type { DbOrTx } from "@omvi/db";
import type { PppoePasswordState, Secrets } from "@omvi/sheet-import";
import { env } from "../../env";
import { createSecretBox } from "../../lib/secrets";
import { getPppoeMode, getSharedPasswordEnc } from "../pppoe-shared";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

/** Keadaan Password PPPoE: "unique" (mode unik), "provided" (bersama dan sudah diisi), atau "empty-shared". */
export async function pppoeStateOf(tx: DbOrTx): Promise<PppoePasswordState> {
  if ((await getPppoeMode(tx)) === "unique") return "unique";
  return (await getSharedPasswordEnc(tx)) ? "provided" : "empty-shared";
}

/** Rahasia untuk satu langkah. Layanan baru menerima SALINAN terenkripsi password bersama (keputusan owner #40a). */
export async function buildSecrets(step: SheetImportStep, tx: DbOrTx): Promise<Secrets> {
  const secrets: Secrets = { encryptPppoePassword: null, encryptSecret: null };
  if (step === "customers") {
    const state = await pppoeStateOf(tx);
    secrets.pppoeState = state;
    if (state === "provided") {
      const shared = await getSharedPasswordEnc(tx);
      const plain = shared ? box.decrypt(shared) : null;
      if (plain) secrets.encryptPppoePassword = () => box.encrypt(plain);
      else secrets.pppoeState = "empty-shared";
    }
  } else if (step === "stock") {
    secrets.encryptSecret = (plain) => box.encrypt(plain);
  }
  return secrets;
}
