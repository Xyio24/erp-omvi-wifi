/**
 * Titik masuk CLI verifikasi OID SNMP ZTE (lihat verify-command.ts dan docs/noc-verifikasi-snmp.md):
 *
 *   corepack pnpm --filter @omvi/poller verify-snmp -- --olt <nama|id> [--pon 1/1/1] [--discover] [--limit 20] [--json]
 */
import { parseArgs } from "node:util";
import { createDb, createSecretBox } from "@omvi/db";
import { loadPollerEnv } from "./env";
import { SecretRedactor } from "./log";
import { runVerifySnmp } from "./verify-command";

// pnpm meneruskan "--" apa adanya pada sebagian versi
const argv = process.argv.slice(2).filter((a) => a !== "--");
const { values } = parseArgs({
  args: argv,
  options: {
    olt: { type: "string" },
    pon: { type: "string", multiple: true },
    discover: { type: "boolean", default: false },
    limit: { type: "string" },
    json: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

const USAGE = `Pemakaian: corepack pnpm --filter @omvi/poller verify-snmp -- --olt <nama|id> [--pon 1/1/1 ...] [--discover] [--limit N] [--json]
  --olt       nama atau id OLT terdaftar (wajib)
  --pon       port PON yang diperiksa (boleh berulang); bawaan: semua PON OLT di database
  --discover  walk seluruh tabel phase state untuk melihat ifIndex yang ada
  --limit     maksimal ONU per PON yang dicetak
  --json      keluaran JSON (mentah + konversi) alih-alih tabel`;

if (values.help || !values.olt) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}
const limit = values.limit === undefined ? undefined : Number(values.limit);
if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
  console.error("--limit harus bilangan bulat >= 1");
  process.exit(1);
}

const env = loadPollerEnv();
const redactor = new SecretRedactor();
const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const { db, pool } = createDb({ url: env.DATABASE_URL, max: 2, applicationName: "omvi-poller-verify" });
let code = 1;
try {
  code = await runVerifySnmp({
    db,
    box,
    redactor,
    olt: values.olt,
    ...(values.pon?.length ? { pons: values.pon } : {}),
    discover: values.discover,
    ...(limit !== undefined ? { limitPerPon: limit } : {}),
    json: values.json,
    print: (line) => console.log(redactor.redact(line)),
  });
} catch (error) {
  console.error(`Verifikasi gagal: ${redactor.redact(error instanceof Error ? error.message : String(error))}`);
} finally {
  await pool.end();
}
process.exit(code);
