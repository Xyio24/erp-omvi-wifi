/**
 * Harus menjadi impor PERTAMA aplikasi staf (app-main.tsx). zod 4 menguji `new Function("")` saat membuat skema
 * objek pertama (di @omvi/core sudah terjadi ketika modul dimuat); di bawah CSP produksi (script-src 'self', tanpa
 * 'unsafe-eval', lihat infra/caddy/Caddyfile) percobaan itu ditolak dan memunculkan laporan pelanggaran CSP.
 * Mode tanpa JIT memberi hasil validasi yang sama. Diuji oleh apps/e2e/tests/13-csp-produksi.spec.ts.
 */
import { z } from "zod";

z.config({ jitless: true });
