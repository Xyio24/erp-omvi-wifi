/**
 * Mode `--click=safe` (rencana 9.2 dan 9.4): mengklik kontrol di main, nav dan dialog dengan aman dan MENCATAT
 * efek yang terlihat. Penulisan ke server (permintaan non-GET ke /api) selalu diblokir oleh context.mjs selama mode ini,
 * jadi tindakan merusak hanya sampai dialog konfirmasi lalu "Batal".
 *
 * Hasilnya baris bukti { role, viewport, path, scope, control, effect, status }: status "ok", "warn", "fail",
 * "no-effect" (masuk daftar R-26) atau "skipped". Berkas evidence.json dan evidence.md ditulis oleh crawl.mjs.
 */
import { openDialogInfo } from "./checks.mjs";

/** Nama kontrol yang merusak/tidak bisa dibatalkan: berhenti di dialog konfirmasi. */
export const DESTRUCTIVE = /hapus|batalkan|\bvoid\b|cabut|isolir|nonaktifkan|reset|putus|tolak|buang|akhiri|terminasi|matikan|regenerasi|regenerate|ganti password|kosongkan|hentikan|pulihkan|berhenti|tutup buku|setujui|validasi/i;
/** Mengakhiri sesi: tidak diklik supaya sesi crawler tetap hidup (dicakup E2E 01). */
const SESSION_END = /^(keluar|logout|sign out)\b|keluar dari/i;
const CLOSE_BUTTON = /^(batal|tutup|kembali|tidak|nanti saja)\b/i;

/** Beri penanda data-qa-id pada kontrol yang terlihat dan kembalikan deskriptornya. */
export async function tagControls(page, { maxPerPage }) {
  return page.evaluate(
    ({ max }) => {
      for (const old of document.querySelectorAll("[data-qa-id]")) old.removeAttribute("data-qa-id");
      const SEL = "a[href], button, [role=button], [role=tab], [role=menuitem], [role=link], summary, input[type=submit], input[type=button]";
      const scopeOf = (el) => {
        if (el.closest("[role=dialog], [role=alertdialog], dialog[open]")) return "dialog";
        if (el.closest("nav, [role=navigation]")) return "nav";
        if (el.closest("header, [role=banner]")) return "header";
        if (el.closest("main, [role=main]")) return "main";
        return "lain";
      };
      const nameOf = (el) => {
        const aria = el.getAttribute("aria-label");
        if (aria) return aria.trim();
        const by = el.getAttribute("aria-labelledby");
        if (by) {
          const t = by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ").trim();
          if (t) return t;
        }
        const t = (el.innerText || el.value || "").trim().replace(/\s+/g, " ");
        if (t) return t.slice(0, 80);
        const img = el.querySelector("img[alt]");
        if (img && img.alt) return img.alt.trim();
        return (el.getAttribute("title") || "").trim();
      };
      const dialogOpen = Boolean(document.querySelector("[role=dialog], [role=alertdialog], dialog[open]"));
      const out = [];
      const counts = new Map();
      let i = 0;
      for (const el of document.querySelectorAll(SEL)) {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (s.display === "none" || s.visibility === "hidden" || r.width <= 1 || r.height <= 1) continue;
        if (el.closest("[aria-hidden=true], [inert]")) continue;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
        const scope = scopeOf(el);
        // Saat dialog terbuka hanya kontrol di dalam dialog yang bisa dijangkau
        if (dialogOpen && scope !== "dialog") continue;
        const role = el.getAttribute("role") || (el.tagName === "A" ? "link" : el.tagName === "SUMMARY" ? "summary" : "button");
        const name = nameOf(el);
        const base = `${scope}|${role}|${name}`;
        const n = (counts.get(base) ?? 0) + 1;
        counts.set(base, n);
        const href = el.tagName === "A" ? el.getAttribute("href") : null;
        el.setAttribute("data-qa-id", String(i));
        out.push({
          id: i,
          key: `${base}|${n}`,
          scope,
          role,
          tag: el.tagName.toLowerCase(),
          name,
          href,
          download: el.hasAttribute("download"),
          blank: el.getAttribute("target") === "_blank",
          type: el.getAttribute("type") || "",
          inForm: Boolean(el.closest("form")),
          expanded: el.getAttribute("aria-expanded"),
          haspopup: el.getAttribute("aria-haspopup"),
        });
        i++;
        if (out.length >= max) break;
      }
      return out;
    },
    { max: maxPerPage },
  );
}

async function snapshot(page, ctlSel, state) {
  const snap = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const toast = document.querySelectorAll("[data-sonner-toast], [role=status]:not([data-spinner]), .toast").length;
    const alerts = [...document.querySelectorAll("[role=alert]")].map((a) => (a.innerText || "").trim().slice(0, 60)).join("|");
    return {
      url: location.pathname + location.search + location.hash,
      mut: window.__qa?.mut ?? 0,
      print: window.__qa?.print ?? 0,
      aria: el ? ["aria-expanded", "aria-pressed", "aria-checked", "aria-selected", "aria-current"].map((a) => el.getAttribute(a)).join(",") : "",
      toast,
      alerts,
      invalid: document.querySelectorAll(":invalid, [aria-invalid=true]").length,
      scroll: (document.querySelector("main")?.scrollTop ?? 0) + window.scrollY,
      active: document.activeElement ? `${document.activeElement.tagName}:${(document.activeElement.innerText || "").slice(0, 20)}` : "",
    };
  }, ctlSel);
  snap.blocked = state.blockedWrites.length;
  return snap;
}

const isBoundaryOrNotFound = (text) => /Terjadi kesalahan|Application error|Unexpected Application Error|404|Halaman tidak ditemukan|tidak ditemukan/i.test(text.slice(0, 400));

/**
 * Jalankan satu kontrol dan kembalikan { status, effect, detail }.
 * `ctx` berisi { page, base, role, viewport, path, state, origUrl, settle }.
 */
async function exercise(ctx, d) {
  const { page, base, state } = ctx;
  const sel = `[data-qa-id="${d.id}"]`;
  const origin = new URL(base).origin;

  if (SESSION_END.test(d.name)) return { status: "skipped", effect: "dilewati: mengakhiri sesi (dicakup E2E 01)", detail: "" };

  // Tautan: periksa tujuan tanpa menjalankan (luar) atau lewat unduhan/navigasi (dalam)
  if (d.tag === "a" && d.href !== null) {
    let target;
    try {
      target = new URL(d.href, page.url());
    } catch {
      return { status: "fail", effect: "href tidak valid", detail: d.href };
    }
    if (/^(javascript|data):/i.test(target.protocol)) return { status: "fail", effect: "href berbahaya", detail: d.href };
    if (["mailto:", "tel:"].includes(target.protocol)) return { status: "ok", effect: `tautan ${target.protocol.replace(":", "")} valid`, detail: d.href.slice(0, 60) };
    if (target.origin !== origin) {
      const ok = target.protocol === "https:" || target.protocol === "http:";
      return { status: ok ? "ok" : "fail", effect: `tautan luar, href diperiksa (${target.hostname})`, detail: `${target.pathname}`.slice(0, 60) };
    }
    const looksDownload = d.download || /\/(export|download)\b|\.(csv|xlsx|pdf)(\?|$)/i.test(target.pathname + target.search);
    if (looksDownload) {
      const res = await page.context().request.get(target.href, { failOnStatusCode: false });
      const cd = res.headers()["content-disposition"] ?? "";
      const okDl = res.status() === 200 && /attachment/i.test(cd);
      return { status: okDl ? "ok" : "fail", effect: `unduhan ${res.status()}${cd ? ` (${cd.split(";")[0]})` : " tanpa header attachment"}`, detail: target.pathname };
    }
    if (d.blank) return { status: "ok", effect: "tab baru, href dalam situs diperiksa", detail: target.pathname };
    // Navigasi dalam situs
    const before = ctx.origUrl;
    await Promise.all([page.waitForLoadState("load", { timeout: 4000 }).catch(() => {}), page.locator(sel).click({ timeout: 3000 })]);
    await page.waitForTimeout(500);
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    const now = await page.evaluate(() => ({ url: location.pathname + location.search, text: document.body.innerText || "", h1: (document.querySelector("h1, h2")?.innerText || "").trim() }));
    const status404 = isBoundaryOrNotFound(now.text) && !/halaman-tidak-ada/.test(target.pathname);
    const changed = now.url !== new URL(before, origin).pathname + new URL(before, origin).search;
    ctx.needRestore = true;
    return {
      status: status404 ? "fail" : "ok",
      effect: `${changed ? `navigasi ke ${now.url}` : "tetap di halaman (hash/sama)"}${status404 ? " tetapi tampil 404/galat" : ""}`,
      detail: now.h1.slice(0, 50),
    };
  }

  const before = await snapshot(page, sel, state);
  const externalBefore = new Set(state.blockedExternal);
  const popupPromise = page.context().waitForEvent("page", { timeout: 1200 }).catch(() => null);
  const downloadPromise = page.waitForEvent("download", { timeout: 1200 }).catch(() => null);
  await page.locator(sel).click({ timeout: 3000 });
  await page.waitForTimeout(450);
  const [popup, download] = await Promise.all([popupPromise, downloadPromise]);
  if (popup) {
    const u = popup.url();
    await popup.close().catch(() => {});
    // Host luar tidak dihubungi (diblokir): catat asalnya sebagai bukti efek "membuka tab luar"
    const blocked = [...state.blockedExternal].filter((o) => !externalBefore.has(o));
    const where = blocked.length ? `tab luar diblokir (${blocked.join(", ")})` : `membuka tab baru (${new URL(u, origin).pathname || u})`;
    return { status: "ok", effect: where, detail: "" };
  }
  if (download) return { status: "ok", effect: `unduhan berkas ${download.suggestedFilename()}`, detail: "" };

  const after = await snapshot(page, sel, state);
  const dlg = await page.evaluate(openDialogInfo);
  const effects = [];

  if (dlg) {
    const destructive = DESTRUCTIVE.test(d.name) || dlg.buttons.some((b) => DESTRUCTIVE.test(b) && !CLOSE_BUTTON.test(b));
    const issues = [];
    if (!dlg.name) issues.push("dialog tanpa nama");
    const closer = dlg.buttons.find((b) => CLOSE_BUTTON.test(b));
    if (destructive && closer) {
      await page.getByRole("dialog").or(page.getByRole("alertdialog")).getByRole("button", { name: closer, exact: false }).first().click({ timeout: 2500 }).catch(() => {});
    } else {
      await page.keyboard.press("Escape");
    }
    await page.waitForTimeout(400);
    let still = await page.evaluate(openDialogInfo);
    if (still) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      still = await page.evaluate(openDialogInfo);
      issues.push(destructive && closer ? `tombol "${closer}" tidak menutup (Escape menutup)` : "Escape tidak menutup dialog");
      if (still) issues.push("dialog tak bisa ditutup");
    }
    // Fokus kembali ke pembuka (bila pembuka masih ada di DOM)
    const focusBack = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return "hilang";
      return document.activeElement === el || el.contains(document.activeElement) ? "ya" : "tidak";
    }, sel);
    if (focusBack === "tidak") issues.push("fokus tidak kembali ke pembuka");
    const blockedNow = state.blockedWrites.length - before.blocked;
    if (blockedNow > 0) issues.push(`permintaan tulis keluar saat membuka dialog (${state.blockedWrites.slice(-1)[0]})`);
    effects.push(`dialog "${dlg.name || "(tanpa nama)"}" ${dlg.role}${destructive ? ", konfirmasi lalu ditutup" : ""}, ditutup dengan ${destructive && closer ? `"${closer}"` : "Escape"}, fokus kembali: ${focusBack}`);
    return { status: issues.length ? "fail" : "ok", effect: effects.join("; "), detail: issues.join("; ") };
  }

  if (after.url !== before.url) {
    const pathChanged = after.url.split("?")[0] !== before.url.split("?")[0];
    effects.push(`URL ${before.url} menjadi ${after.url}`);
    if (pathChanged) ctx.needRestore = true;
  }
  if (d.role === "tab") {
    const sel2 = await page.evaluate((s) => document.querySelector(s)?.getAttribute("aria-selected"), sel);
    if (sel2 !== "true") return { status: "fail", effect: effects.join("; ") || "tab diklik", detail: `aria-selected=${sel2}` };
    effects.push("aria-selected=true");
    // Panel tab berganti tanpa mengubah jalur: muat ulang ke keadaan awal supaya kontrol panel pertama yang masih
    // antre (mis. tombol Ack di tab Aktif) tidak hilang dan berakhir "dilewati" (gerbang v2b M2: 472 kontrol)
    ctx.needRestore = true;
  }
  if (after.aria !== before.aria) effects.push(`status ARIA ${before.aria || "-"} menjadi ${after.aria || "-"}`);
  if (after.blocked > before.blocked) effects.push(`permintaan tulis diblokir (${state.blockedWrites.slice(-1)[0]})`);
  if (after.print > before.print) effects.push("memanggil cetak");
  if (after.toast > before.toast) effects.push("muncul notifikasi");
  if (after.invalid > before.invalid || (after.alerts && after.alerts !== before.alerts)) effects.push(`validasi/pesan tampil (${after.alerts || `${after.invalid} field tidak valid`})`.slice(0, 120));
  if (after.mut > before.mut + 1) effects.push(`DOM berubah (${after.mut - before.mut} mutasi)`);
  if (after.scroll !== before.scroll) effects.push("gulir bergerak");
  if (after.active !== before.active && effects.length === 0) effects.push("fokus berpindah");

  const submitLike = d.type === "submit" || (d.inForm && d.tag === "button" && d.type !== "button");
  if (submitLike && after.blocked > before.blocked && after.invalid === before.invalid && !after.alerts) {
    return { status: "warn", effect: effects.join("; "), detail: "formulir kosong terkirim tanpa pesan validasi (permintaan diblokir)" };
  }
  if (DESTRUCTIVE.test(d.name) && after.blocked > before.blocked) {
    return { status: "warn", effect: effects.join("; "), detail: "tindakan merusak langsung mengirim permintaan tanpa dialog konfirmasi (diblokir)" };
  }
  if (!effects.length) return { status: "no-effect", effect: "tidak ada efek yang teramati", detail: "" };
  return { status: "ok", effect: effects.join("; "), detail: "" };
}

/** Kembalikan halaman ke keadaan awal setelah satu aksi (tutup dialog, kembali ke URL awal). */
async function restore(ctx) {
  const { page, origUrl, base } = ctx;
  for (let i = 0; i < 2; i++) {
    if (await page.evaluate(openDialogInfo)) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
    }
  }
  // Menu dan laci yang masih terbuka (menu akun, "Aksi lain") menutupi kontrol berikutnya: tutup dengan Escape
  for (let i = 0; i < 2; i++) {
    const menuOpen = await page.evaluate(() =>
      [...document.querySelectorAll("[role=menu], [aria-haspopup][aria-expanded=true]")].some((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (el.getAttribute("role") === "menu" || el.getAttribute("aria-expanded") === "true");
      }),
    );
    if (!menuOpen) break;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
  const cur = await page.evaluate(() => location.pathname + location.search);
  if (ctx.needRestore || cur !== new URL(origUrl, base).pathname + new URL(origUrl, base).search) {
    await page.goto(new URL(origUrl, base).href, { waitUntil: "load", timeout: 30_000 }).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(400);
    ctx.needRestore = false;
  }
}

/**
 * Klik semua kontrol di halaman ini. `seenShared` (Set) mencegah kontrol nav/header yang sama dicoba ulang di
 * setiap halaman untuk role dan viewport yang sama.
 */
export async function clickSafe({ page, base, role, viewport, path, state, seenShared, maxPerPage = 40 }) {
  const evidence = [];
  const ctx = { page, base, role, viewport, path, state, origUrl: page.url().replace(base, "") || "/", needRestore: false };
  state.blockWrites = true;
  try {
    const first = await tagControls(page, { maxPerPage: 400 });
    const todo = first.filter((d) => {
      if (d.scope === "nav" || d.scope === "header") {
        const k = `${role}|${viewport}|${d.key}`;
        if (seenShared.has(k)) return false;
        seenShared.add(k);
      }
      return true;
    });
    const queue = todo.slice(0, maxPerPage);
    const skippedCount = todo.length - queue.length;
    for (const d of queue) {
      const entry = { role, viewport, path, scope: d.scope, control: { role: d.role, tag: d.tag, name: d.name, href: d.href }, status: "skipped", effect: "", detail: "" };
      try {
        const fresh = await tagControls(page, { maxPerPage: 400 });
        const target = fresh.find((x) => x.key === d.key);
        if (!target) {
          entry.effect = "kontrol hilang setelah aksi sebelumnya";
        } else {
          const res = await exercise(ctx, target);
          Object.assign(entry, res);
        }
      } catch (e) {
        entry.status = "skipped";
        entry.effect = `tidak bisa diklik: ${String(e.message).split("\n")[0].slice(0, 100)}`;
      }
      evidence.push(entry);
      await restore(ctx).catch(() => {});
    }
    if (skippedCount > 0) evidence.push({ role, viewport, path, scope: "-", control: { role: "-", tag: "-", name: `${skippedCount} kontrol lain di halaman ini melewati batas ${maxPerPage}`, href: null }, status: "skipped", effect: "batas per halaman (--click-max)", detail: "" });
  } finally {
    state.blockWrites = false;
  }
  return evidence;
}
