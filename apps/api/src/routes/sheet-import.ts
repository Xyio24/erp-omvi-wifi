/**
 * Menu Impor Data: impor export spreadsheet lama dari web (kontrak lengkap di @omvi/core: SHEET_IMPORT_API_BASE).
 *
 * Aturan:
 *  - Hanya owner dan super admin (requireRole() tanpa peran tambahan). Menyimpan langkah keuangan dan mode timpa
 *    lebih ketat lagi: hanya peran owner, sesi login < 8 jam, frasa konfirmasi, dan catatan cadangan. Mengubah kunci
 *    penyimpanan (PUT /lock) hanya peran owner, dan membukanya juga butuh sesi login < 8 jam.
 *  - Urutan penjaga tiap route: peran -> pembatas laju per pengguna -> batas ukuran badan -> validasi bentuk badan
 *    (400) -> baru logika (termasuk pemeriksaan owner). Galat selalu `{ error, code }` (kecuali 400 validasi bentuk).
 *  - Berkas dan hasil hanya ada di memori sesi impor (lihat services/sheet-import/session-store.ts).
 *  - Tanpa idempotent(): setiap simulasi dan penyimpanan terikat satu simulasi sekali pakai.
 */
import { randomUUID } from "node:crypto";
import {
  SHEET_IMPORT_LIMITS,
  SHEET_IMPORT_STEPS,
  SHEET_IMPORT_WRITE_STEPS,
  type ApplyRequest,
  type LockRequest,
  type SimulateRequest,
  type UploadResponse,
} from "@omvi/core";
import { sha256Hex, describeWorkbook } from "@omvi/sheet-import";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { auth } from "../auth";
import { db } from "../db";
import { clientIp, type AuditActor } from "../lib/audit";
import { pgError } from "../lib/errors";
import { rateLimitStore } from "../lib/rate-limit";
import { uuidParam, v } from "../lib/validate";
import { requireRole } from "../middleware/auth";
import { auditImport, hashPrefix } from "../services/sheet-import/audit";
import { ImportApiError, ImportValidationError, importError } from "../services/sheet-import/errors";
import { lockChangeDenial, writeLock } from "../services/sheet-import/lock";
import { ParseFailure, parseInChild } from "../services/sheet-import/parse-host";
import { runApply, runSimulate, type RunCtx } from "../services/sheet-import/runner";
import { addFile, nowMs, removeFile, sessionStore, type ImportSession, type StoredFile } from "../services/sheet-import/session-store";
import { buildState, fileViewOf, invalidateStateMemo } from "../services/sheet-import/state";
import type { AuthedEnv } from "../types";

const L = SHEET_IMPORT_LIMITS;

interface ImportEnv {
  Variables: AuthedEnv["Variables"] & { authSession: { id: string; createdAt: Date } };
}
type Ctx = Context<ImportEnv>;

// ---------------------------------------------------------------------------
// Penjaga

/** Sesi login better-auth (id dan waktu dibuat): dasar sesi impor dan syarat "sesi segar". */
const withAuthSession = createMiddleware<ImportEnv>(async (c, next) => {
  const s = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!s) throw new HTTPException(401, { message: "Silakan login terlebih dahulu" });
  c.set("authSession", { id: s.session.id, createdAt: new Date(s.session.createdAt) });
  await next();
});

/** Pembatas laju per pengguna per 10 menit; jawabannya memakai bentuk galat menu ({ error, code: "rate_limited" }). */
function limited(name: keyof typeof L.rateLimits) {
  return createMiddleware<ImportEnv>(async (c, next) => {
    const { count, ttlSec } = await rateLimitStore().hit(`sheet-import:${name}:${c.get("user").id}`, L.rateWindowSec);
    if (count > L.rateLimits[name]) {
      c.header("Retry-After", String(ttlSec));
      return importError(c, "rate_limited");
    }
    await next();
  });
}

const jsonLimit = bodyLimit({ maxSize: L.jsonBodyBytes, onError: (c) => importError(c, "body_too_large") });
const uploadLimit = bodyLimit({ maxSize: L.maxFileBytes + L.multipartOverheadBytes, onError: (c) => importError(c, "body_too_large") });

// ---------------------------------------------------------------------------
// Skema badan (ketat: kolom asing ditolak)

const realDate = (s: string): boolean => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
const dateText = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Format tanggal YYYY-MM-DD")
  .refine(realDate, "Tanggal tidak ada di kalender");

const simulateSchema = z.strictObject({
  step: z.enum(SHEET_IMPORT_STEPS),
  update: z.boolean().optional(),
  oltName: z.string().trim().max(L.oltNameMax).optional(),
  from: dateText.optional(),
  to: dateText.optional(),
  today: dateText.optional(),
});

const applySchema = z.strictObject({
  reviewId: z.uuid(),
  step: z.enum(SHEET_IMPORT_WRITE_STEPS),
  update: z.boolean(),
  confirmPhrase: z.string().max(200).optional(),
  backup: z.strictObject({ confirmed: z.boolean(), note: z.string().max(400) }).optional(),
  warningsAcknowledged: z.number().int().min(0).max(1_000_000).optional(),
});

const lockSchema = z.strictObject({ applyEnabled: z.boolean() });

// ---------------------------------------------------------------------------
// Pembantu

function mapError(c: Ctx, e: unknown): Response {
  if (e instanceof ImportApiError) return importError(c, e.code, e.vars, e.extra);
  if (e instanceof ImportValidationError) return c.json({ error: "Data tidak valid", issues: [{ path: e.path, message: e.message }] }, 400);
  if (e instanceof HTTPException) throw e;
  const requestId = c.get("requestId") ?? "-";
  const pg = pgError(e);
  // Menunggu kunci habis atau melewati batas waktu: ada pekerjaan lain di database; tidak ada yang tersimpan
  if (pg?.code === "55P03" || pg?.code === "57014") return importError(c, "busy");
  // Pesan galat asli bisa memuat SQL dan nilai baris spreadsheet: ke log hanya jenis galat, kode, dan nomor permintaan
  if (process.env.NODE_ENV !== "test") console.error("[sheet-import] galat tak terduga", { requestId, name: e instanceof Error ? e.name : typeof e, pgCode: pg?.code });
  return importError(c, "internal", { requestId });
}

async function respond(c: Ctx, fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    return mapError(c, e);
  }
}

/** Pelaku audit dari permintaan ini (sama dengan auditActor, untuk konteks yang membawa sesi login). */
function actorOf(c: Ctx): AuditActor {
  const user = c.get("user");
  return { userId: user.id, label: user.name, ip: clientIp(c), userAgent: c.req.header("user-agent") ?? null };
}

function runCtx(c: Ctx): RunCtx {
  const user = c.get("user");
  return { user: { id: user.id, roles: user.roles }, actor: actorOf(c), authSession: c.get("authSession"), requestId: c.get("requestId") ?? "-" };
}

/** Sesi impor pengguna ini bila dibuka oleh sesi login ini (login lain menggantikannya); null bila belum ada. */
function findSession(c: Ctx): ImportSession | null {
  return sessionStore.find(c.get("user").id, c.get("authSession"));
}

/** Sesi impor milik sesi login ini; no_session bila belum ada berkas diunggah. */
function currentSession(c: Ctx): ImportSession {
  const s = findSession(c);
  if (!s) throw new ImportApiError("no_session");
  return s;
}

/** Nama berkas aman untuk disimpan dan ditampilkan: tanpa path, tanpa huruf kontrol, panjang terbatas. */
export function cleanFileName(raw: string): string {
  const base = (raw.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (base.length <= 120) return base;
  const ext = base.toLowerCase().endsWith(".xlsx") ? ".xlsx" : "";
  return base.slice(0, 120 - ext.length) + ext;
}

// ---------------------------------------------------------------------------
// Route

export const sheetImportRoutes = new Hono<ImportEnv>()
  .use("*", requireRole(), withAuthSession)

  .get("/state", (c) => respond(c, async () => c.json(await buildState(findSession(c)))))

  .post("/files", limited("upload"), uploadLimit, (c) =>
    respond(c, async () => {
      if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return importError(c, "not_xlsx");
      let form: Record<string, unknown>;
      try {
        form = await c.req.parseBody();
      } catch {
        return importError(c, "not_xlsx");
      }
      const file = form.file;
      if (!(file instanceof File)) return importError(c, "not_xlsx");
      if (file.size > L.maxFileBytes) return importError(c, "file_too_large");
      const name = cleanFileName(file.name);
      if (!/\.xlsx$/i.test(name)) return importError(c, "not_xlsx");

      const user = c.get("user");
      // Sesi baru dibuat SETELAH berkas terbaca: berkas yang ditolak tidak menghabiskan jatah sesi
      const existing = findSession(c);
      const replacing = existing ? [...existing.files.values()].some((f) => f.name === name) : false;
      if (existing && !replacing && existing.files.size >= L.maxFiles) throw new ImportApiError("too_many_files");

      const bytes = new Uint8Array(await file.arrayBuffer());
      let parsed;
      try {
        parsed = await parseInChild(name, bytes);
      } catch (e) {
        if (e instanceof ParseFailure) return importError(c, e.code);
        throw e;
      }
      const stored: StoredFile = {
        id: randomUUID(),
        name,
        sizeBytes: bytes.length,
        sha256: sha256Hex(bytes),
        uploadedAt: new Date(),
        workbook: parsed.workbook,
        cells: parsed.cells,
        description: describeWorkbook(parsed.workbook),
      };
      const session = sessionStore.getOrCreate(user.id, c.get("authSession"));
      addFile(session, stored);
      sessionStore.touch(session);
      await auditImport(db, actorOf(c), "sheet_import.upload", session.id, {
        sizeBytes: stored.sizeBytes,
        fileHashes: [hashPrefix(stored.sha256)],
        kinds: stored.description.kinds,
        fileCount: session.files.size,
      }).catch(() => undefined);
      const body: UploadResponse = { file: fileViewOf(stored), state: await buildState(session) };
      return c.json(body, 201);
    }),
  )

  .delete("/files/:id", limited("session"), v("param", uuidParam), (c) =>
    respond(c, async () => {
      const session = currentSession(c);
      const removed = removeFile(session, c.req.valid("param").id);
      sessionStore.touch(session);
      await auditImport(db, actorOf(c), "sheet_import.file_delete", session.id, { fileHashes: [hashPrefix(removed.sha256)], fileCount: session.files.size }).catch(() => undefined);
      return c.json(await buildState(session));
    }),
  )

  .delete("/session", limited("session"), (c) =>
    respond(c, async () => {
      const session = findSession(c);
      if (session) {
        await auditImport(db, actorOf(c), "sheet_import.session_end", session.id, { fileCount: session.files.size }).catch(() => undefined);
        sessionStore.destroy(session.userId);
        invalidateStateMemo();
      }
      return c.json(await buildState(null));
    }),
  )

  .post("/session/extend", limited("session"), jsonLimit, (c) =>
    respond(c, async () => {
      const session = currentSession(c);
      sessionStore.touch(session);
      return c.json(await buildState(session));
    }),
  )

  .post("/simulate", limited("simulate"), jsonLimit, v("json", simulateSchema), (c) =>
    respond(c, async () => {
      const session = currentSession(c);
      const body = c.req.valid("json") satisfies SimulateRequest;
      return c.json(await runSimulate(runCtx(c), session, body));
    }),
  )

  .post("/apply", limited("apply"), jsonLimit, v("json", applySchema), (c) =>
    respond(c, async () => {
      const session = currentSession(c);
      const body = c.req.valid("json") satisfies ApplyRequest;
      return c.json(await runApply(runCtx(c), session, body));
    }),
  )

  .get("/runs/:id/report", v("param", uuidParam), (c) =>
    respond(c, async () => {
      const run = findSession(c)?.runs.get(c.req.valid("param").id);
      if (!run?.report) return importError(c, "run_not_found");
      const filename = `${run.report.reportPrefix}-${run.view.today}.md`.replace(/[^A-Za-z0-9._-]/g, "-");
      return c.body(run.report.markdown, 200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-Content-Type-Options": "nosniff",
      });
    }),
  )

  .put("/lock", limited("lock"), jsonLimit, v("json", lockSchema), (c) =>
    respond(c, async () => {
      const body = c.req.valid("json") satisfies LockRequest;
      const user = c.get("user");
      const actor = actorOf(c);
      // Hanya owner, dan membuka kunci butuh login segar. Setelah validasi badan (lihat lockChangeDenial)
      const denial = lockChangeDenial(user, body.applyEnabled, c.get("authSession").createdAt.getTime(), nowMs());
      if (denial) {
        await auditImport(db, actor, "sheet_import.lock_rejected", "lock", { code: denial, applyEnabled: body.applyEnabled }).catch(() => undefined);
        throw new ImportApiError(denial);
      }
      const state = await db.transaction(async (tx) => {
        const next = await writeLock(tx, body.applyEnabled, user.id, nowMs());
        await auditImport(tx, actor, "sheet_import.lock", "lock", { applyEnabled: next.applyEnabled, openUntil: next.openUntil });
        return next;
      });
      return c.json(state);
    }),
  );
