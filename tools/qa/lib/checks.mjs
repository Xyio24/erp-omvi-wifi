/**
 * Pemeriksaan yang dijalankan DI DALAM halaman (page.evaluate). Setiap fungsi harus berdiri sendiri: tidak boleh
 * memakai variabel di luar badan fungsi, karena fungsi dikirim ke browser sebagai teks.
 *
 * Setiap fungsi mengembalikan daftar isu { kind, detail, severity } dengan severity "fail" (menggagalkan crawler),
 * "warn" (dilaporkan, perlu ditinjau) atau "info".
 */

/** Pemeriksaan dasar: overflow, error boundary, teks Inggris, nama field/tombol, tautan kosong, gambar rusak, landmark, judul. */
export function basicChecks({ mobile, landmarks }) {
  const issues = [];
  const add = (kind, detail, severity = "fail") => issues.push({ kind, detail, severity });
  const ENGLISH_WORDS = /\b(Loading\.\.\.|Submit|Cancel|Save|Delete|Search|No data|No results|Something went wrong|Undefined|Lorem ipsum|TODO|Click here|Sign in|Log in|Log out|Welcome)\b|\[object Object\]|\bNaN\b|\bundefined\b/;
  const doc = document.documentElement;
  const mainEl = document.querySelector("main");

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const describe = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).split(" ").filter(Boolean).slice(0, 3).join(".")}`;
  const nameOf = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim() || (el.getAttribute("aria-labelledby") ? "labelledby" : "");

  // Overflow horizontal: pernyataan keras di 360 dan 390 (documentElement dan main)
  const docOverflow = doc.scrollWidth > window.innerWidth + 1;
  const mainOverflow = mainEl ? mainEl.scrollWidth > mainEl.clientWidth + 1 : false;
  if (docOverflow || mainOverflow) {
    const culprits = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > window.innerWidth + 1 && getComputedStyle(el).position !== "fixed") {
        let p = el.parentElement;
        let scrollable = false;
        while (p && p !== document.body) {
          const ox = getComputedStyle(p).overflowX;
          if (ox === "auto" || ox === "scroll" || ox === "hidden") {
            scrollable = true;
            break;
          }
          p = p.parentElement;
        }
        if (!scrollable) culprits.push(describe(el));
      }
      if (culprits.length >= 5) break;
    }
    add(
      "overflow-x",
      `documentElement ${doc.scrollWidth}/${window.innerWidth}, main ${mainEl ? `${mainEl.scrollWidth}/${mainEl.clientWidth}` : "-"}; ${culprits.join(" | ")}`,
      mobile ? "fail" : "warn",
    );
  }

  const text = document.body.innerText || "";
  if (/Terjadi kesalahan|Something went wrong|Application error|Unexpected Application Error/i.test(text) && !/tidak ditemukan/i.test(text.slice(0, 80))) {
    add("error-boundary", text.slice(0, 160).replace(/\s+/g, " "));
  }
  const m = text.match(ENGLISH_WORDS);
  if (m) add("teks-inggris/placeholder", m[0]);

  for (const el of document.querySelectorAll("input, select, textarea")) {
    if (!visible(el)) continue;
    const type = el.getAttribute("type");
    if (type === "hidden") continue;
    const hasLabel = el.labels && el.labels.length > 0;
    if (!hasLabel && !el.closest("label") && !nameOf(el)) {
      add("field-tanpa-label", `${el.tagName.toLowerCase()}[type=${type ?? ""}] name=${el.getAttribute("name") ?? ""} placeholder=${el.getAttribute("placeholder") ?? ""}`);
    }
  }
  for (const el of document.querySelectorAll("button, a[href], [role=button]")) {
    if (!visible(el)) continue;
    const label = (el.innerText || "").trim() || nameOf(el) || (el.querySelector("img[alt]:not([alt=''])") ? "img" : "");
    if (!label) add("tombol-tanpa-nama", describe(el));
  }
  for (const a of document.querySelectorAll("a")) {
    const h = a.getAttribute("href");
    if (visible(a) && (h === "" || h === "#")) add("tautan-kosong", (a.innerText || "").trim().slice(0, 40));
  }
  for (const img of document.querySelectorAll("img")) {
    if (!visible(img)) continue;
    if (img.complete && img.naturalWidth === 0) add("gambar-rusak", img.getAttribute("src") ?? "");
    if (!img.hasAttribute("alt")) add("gambar-tanpa-alt", img.getAttribute("src") ?? "", "warn");
    if (!(img.getAttribute("width") && img.getAttribute("height")) && !img.style.aspectRatio) add("gambar-tanpa-dimensi", img.getAttribute("src")?.slice(0, 60) ?? "", "warn");
  }
  for (const el of document.querySelectorAll("button, a, th, td, h1, h2, h3, label")) {
    if (!visible(el)) continue;
    const s = getComputedStyle(el);
    // Teks tersembunyi visual (sr-only: 1px, clip/clip-path) memang terpotong dan tetap terbaca pembaca layar
    const srOnly = el.getBoundingClientRect().width <= 1 || /inset\(50%\)/.test(s.clipPath) || (s.clip && s.clip !== "auto");
    if (!srOnly && (s.overflow === "hidden" || s.overflowX === "hidden") && s.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 2 && s.whiteSpace === "nowrap") {
      add("teks-terpotong", (el.innerText || "").trim().slice(0, 50), "warn");
    }
  }

  // Landmark dan judul (R-39). Halaman cetak dan halaman tanpa kerangka boleh tanpa banner/nav.
  if (landmarks) {
    const count = (sel) => document.querySelectorAll(sel).length;
    if (count("main, [role=main]") !== 1) add("landmark-main", `jumlah main = ${count("main, [role=main]")}`, "warn");
    // "app": banner, nav, footer. "public": banner dan footer (halaman publik dan formulir fokus tanpa bilah tab).
    // Dihitung dari pohon aksesibilitas bila bisa: footer di dalam <main> bukan landmark contentinfo.
    if (landmarks === "app" || landmarks === "public") {
      const outsideMain = (sel) => [...document.querySelectorAll(sel)].filter((el) => !el.closest("main, article, section, aside, nav")).length;
      if (!count("header, [role=banner]")) add("landmark-banner", "tidak ada header/banner", "warn");
      if (landmarks === "app" && !count("nav, [role=navigation]")) add("landmark-nav", "tidak ada nav", "warn");
      if (!outsideMain("footer") && !count("[role=contentinfo]")) add("landmark-footer", "tidak ada footer/contentinfo", "warn");
    }
  }
  if (!document.title.trim()) add("judul-kosong", "document.title kosong", "warn");
  if (!document.documentElement.lang) add("html-lang", "atribut lang kosong", "warn");

  return issues;
}

/** Aturan scroll-padding (rencana 2.8): bar tetap/lengket yang menutupi wadah gulir harus diimbangi scroll-padding. */
export function scrollPaddingCheck() {
  const issues = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const main = document.querySelector("main");
  const scrollsInternally = (el) => el && ["auto", "scroll"].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1;
  const container = scrollsInternally(main) ? main : document.scrollingElement || document.documentElement;
  const cr = container === document.documentElement || container === document.scrollingElement ? { top: 0, bottom: vh, left: 0, right: vw } : container.getBoundingClientRect();
  const cs = getComputedStyle(container === document.scrollingElement ? document.documentElement : container);
  const padTop = parseFloat(cs.scrollPaddingTop) || 0;
  const padBottom = parseFloat(cs.scrollPaddingBottom) || 0;

  let needTop = 0;
  let needBottom = 0;
  const culprits = [];
  for (const el of document.querySelectorAll("body *")) {
    const s = getComputedStyle(el);
    if (s.position !== "fixed" && s.position !== "sticky") continue;
    if (s.display === "none" || s.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width < vw * 0.4 || r.height < 24 || r.height > 220) continue;
    // Hanya bar yang menempel di tepi atas/bawah wadah dan benar-benar menumpuk di atas area gulir
    const overlapH = Math.min(r.right, cr.right) - Math.max(r.left, cr.left);
    if (overlapH < (cr.right - cr.left) * 0.4) continue;
    if (r.top <= cr.top + 2 && r.bottom > cr.top) {
      // Bar atas hanya menutupi konten bila konten berada di bawahnya (fixed) atau bila sticky di dalam wadah gulir
      const covers = s.position === "fixed" || container.contains(el);
      if (covers) {
        needTop = Math.max(needTop, r.bottom - cr.top);
        culprits.push(`${el.tagName.toLowerCase()} atas ${Math.round(r.height)}px`);
      }
    } else if (r.bottom >= cr.bottom - 2 && r.top < cr.bottom) {
      const covers = s.position === "fixed" || container.contains(el);
      if (covers) {
        needBottom = Math.max(needBottom, cr.bottom - r.top);
        culprits.push(`${el.tagName.toLowerCase()} bawah ${Math.round(r.height)}px`);
      }
    }
  }
  if (needTop > 0 && padTop + 2 < needTop) issues.push({ kind: "scroll-padding-top", detail: `perlu >= ${Math.round(needTop)}px, ada ${padTop}px (${culprits.join(", ")})`, severity: "fail" });
  if (needBottom > 0 && padBottom + 2 < needBottom) issues.push({ kind: "scroll-padding-bottom", detail: `perlu >= ${Math.round(needBottom)}px, ada ${padBottom}px (${culprits.join(", ")})`, severity: "fail" });
  return issues;
}

/** Ukuran target sentuh. Dijalankan hanya pada viewport sentuh (isMobile + hasTouch). */
export function tapCheck({ min }) {
  const issues = [];
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  if (!coarse) issues.push({ kind: "tap-bukan-coarse", detail: "media pointer: coarse tidak berlaku; viewport bukan sentuh", severity: "fail" });
  const sel = "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch], [role=menuitem], [role=link], [role=option], [role=checkbox], [role=radio], [tabindex]:not([tabindex='-1'])";
  const seen = new Set();
  const small = [];
  const describe = (el) => `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} "${((el.innerText || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || "").trim().replace(/\s+/g, " ")).slice(0, 36)}"`;
  for (const el of document.querySelectorAll(sel)) {
    // Kotak centang/radio asli dihitung lewat label pembungkusnya
    const target = (el.matches("input[type=checkbox], input[type=radio], input[type=file]") && el.closest("label")) || el;
    if (seen.has(target)) continue;
    seen.add(target);
    const s = getComputedStyle(target);
    if (s.display === "none" || s.visibility === "hidden") continue;
    const r = target.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue; // sr-only
    if (target.disabled) continue;
    // Tautan sebaris di dalam kalimat dikecualikan (WCAG 2.5.8, pengecualian inline)
    if (target.tagName === "A" && s.display === "inline") {
      const parentText = (target.parentElement?.innerText || "").trim();
      if (parentText.length > (target.innerText || "").trim().length + 12) continue;
    }
    if (r.width + 0.5 < min || r.height + 0.5 < min) small.push({ d: describe(target), w: Math.round(r.width), h: Math.round(r.height) });
  }
  if (small.length) {
    issues.push({
      kind: "tap-terlalu-kecil",
      detail: `${small.length} target di bawah ${min}px: ${small.slice(0, 8).map((x) => `${x.d} ${x.w}x${x.h}`).join("; ")}`,
      severity: "fail",
      count: small.length,
    });
  }
  return issues;
}

/** Kursor: pointer pada kontrol aktif, not-allowed pada kontrol nonaktif (R-39). */
export function cursorCheck() {
  const issues = [];
  const bad = [];
  const describe = (el) => `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""} "${((el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ")).slice(0, 30)}"`;
  const enabledSel = "a[href], button:not(:disabled), summary, select:not(:disabled), [role=button]:not([aria-disabled=true]), [role=tab]:not([aria-disabled=true]), [role=switch]:not([aria-disabled=true]), [role=menuitem]:not([aria-disabled=true]), [role=option]:not([aria-disabled=true]), label[for], input[type=checkbox]:not(:disabled), input[type=radio]:not(:disabled), input[type=file]:not(:disabled)";
  const disabledSel = "button:disabled, select:disabled, input[type=checkbox]:disabled, input[type=radio]:disabled, [aria-disabled=true]";
  const seen = new Set();
  for (const el of document.querySelectorAll(enabledSel)) {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    // Kotak centang sr-only: yang dihitung label pembungkusnya
    if (el.matches("input[type=checkbox], input[type=radio], input[type=file]") && el.closest("label")) continue;
    if (el.tagName === "LABEL" && !el.querySelector("input[type=checkbox], input[type=radio], input[type=file]") && !el.control) continue;
    if (s.cursor !== "pointer") bad.push(`${describe(el)} cursor=${s.cursor}`);
    seen.add(el);
  }
  for (const el of document.querySelectorAll("label")) {
    if (!el.querySelector("input[type=checkbox]:not(:disabled), input[type=radio]:not(:disabled), input[type=file]:not(:disabled)")) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if (getComputedStyle(el).cursor !== "pointer") bad.push(`${describe(el)} (label kotak centang) cursor=${getComputedStyle(el).cursor}`);
  }
  if (bad.length) issues.push({ kind: "kursor-bukan-pointer", detail: `${bad.length} kontrol aktif: ${bad.slice(0, 6).join("; ")}`, severity: "fail", count: bad.length });
  const badDisabled = [];
  for (const el of document.querySelectorAll(disabledSel)) {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if (s.cursor !== "not-allowed" && !(el.closest("label") && getComputedStyle(el.closest("label")).cursor === "not-allowed")) badDisabled.push(`${describe(el)} cursor=${s.cursor} pointer-events=${s.pointerEvents}`);
  }
  if (badDisabled.length) issues.push({ kind: "kursor-nonaktif-bukan-not-allowed", detail: `${badDisabled.length} kontrol nonaktif: ${badDisabled.slice(0, 6).join("; ")}`, severity: "fail", count: badDisabled.length });
  return issues;
}

/** Animasi yang masih berjalan. Dengan reduced-motion hanya spinner yang boleh bergerak. */
export function motionCheck() {
  const running = document.getAnimations().filter((a) => a.playState === "running");
  const describe = (a) => {
    const t = a.effect && a.effect.target;
    const name = a.animationName || a.transitionProperty || "transisi";
    return `${t ? `${t.tagName.toLowerCase()}.${String(t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className).split(" ").filter(Boolean).slice(0, 2).join(".")}` : "?"} ${name}`;
  };
  const isSpinner = (a) => {
    const t = a.effect && a.effect.target;
    if (!t) return false;
    const cls = String(t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className);
    return /animate-spin|spinner/.test(cls) || /spin/i.test(a.animationName || "") || Boolean(t.closest("[role=status], [data-spinner]")) || t.matches("[data-spinner]");
  };
  const bad = running.filter((a) => !isSpinner(a));
  return bad.length ? [{ kind: "animasi-berjalan", detail: `${bad.length} animasi: ${bad.slice(0, 6).map(describe).join("; ")}`, severity: "fail", count: bad.length }] : [];
}

/** Kaca: daftar elemen ber-backdrop-filter. Bila `expectSolid`, tidak boleh ada yang tersisa dan latar harus buram. */
export function glassCheck({ expectSolid }) {
  const glass = [];
  for (const el of document.querySelectorAll("body *")) {
    const s = getComputedStyle(el);
    const bf = s.backdropFilter || s.webkitBackdropFilter;
    if (bf && bf !== "none") {
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      const bg = s.backgroundColor;
      const m = bg.match(/rgba?\(([^)]+)\)/);
      const alpha = m ? (m[1].split(/[,/ ]+/).filter(Boolean).length >= 4 ? parseFloat(m[1].split(/[,/ ]+/).filter(Boolean)[3]) : 1) : 0;
      glass.push({ d: `${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).split(" ").filter(Boolean).slice(0, 2).join(".")}`, filter: bf.slice(0, 40), alpha });
    }
  }
  const issues = [{ kind: "kaca-jumlah", detail: String(glass.length), severity: "info", count: glass.length }];
  if (expectSolid && glass.length) {
    issues.push({ kind: "kaca-tidak-solid", detail: `${glass.length} elemen masih ber-backdrop-filter: ${glass.slice(0, 5).map((g) => `${g.d} ${g.filter}`).join("; ")}`, severity: "fail", count: glass.length });
  }
  if (expectSolid) {
    const translucent = glass.filter((g) => g.alpha < 0.99);
    if (translucent.length) issues.push({ kind: "kaca-latar-tembus", detail: translucent.slice(0, 5).map((g) => `${g.d} alpha=${g.alpha}`).join("; "), severity: "fail" });
  }
  return issues;
}

/** Peringatan metrik halaman: judul dan jumlah node, untuk laporan. */
export function pageFacts() {
  const main = document.querySelector("main");
  return {
    title: document.title,
    h1: (document.querySelector("h1")?.innerText || "").trim().slice(0, 80),
    nodes: document.getElementsByTagName("*").length,
    mainScrolls: Boolean(main && main.scrollHeight > main.clientHeight + 1 && ["auto", "scroll"].includes(getComputedStyle(main).overflowY)),
    coarse: window.matchMedia("(pointer: coarse)").matches,
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    reducedTransparency: window.matchMedia("(prefers-reduced-transparency: reduce)").matches,
  };
}

/** Ukuran halaman penuh: gabungan tinggi dokumen dan isi <main> yang menggulir sendiri. */
export function fullHeight() {
  const m = document.querySelector("main");
  return Math.max(document.documentElement.scrollHeight, m ? m.scrollHeight + m.getBoundingClientRect().top : 0);
}

/** Satu pemeriksaan fokus untuk elemen aktif saat ini (dipanggil setelah setiap Tab). */
export function focusStop() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return { ok: false, tag: "body" };
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();

  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = (c) => {
    const f = (v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = lum(a) > lum(b) ? [a, b] : [b, a];
    return (lum(hi) + 0.05) / (lum(lo) + 0.05);
  };
  // Latar efektif di SEKITAR cincin: cincin (outline dengan offset, box-shadow spread) digambar di luar elemen,
  // jadi yang dihitung leluhur pertama dengan alpha > 0.9, bukan isi elemen itu sendiri (tombol merah/biru
  // tidak boleh dibandingkan dengan warnanya sendiri). Tanpa leluhur berlatar: putih.
  let bg = { r: 255, g: 255, b: 255, a: 1 };
  for (let p = el.parentElement; p; p = p.parentElement) {
    const c = parse(getComputedStyle(p).backgroundColor);
    if (c && c.a > 0.9) {
      bg = c;
      break;
    }
  }

  const rings = [];
  if (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) {
    const c = parse(s.outlineColor);
    if (c) rings.push({ kind: "outline", width: parseFloat(s.outlineWidth), contrast: ratio(c, bg) });
  }
  // box-shadow: "rgb(...) 0px 0px 0px 2px" (tanpa inset)
  const shadows = String(s.boxShadow).match(/rgba?\([^)]+\)\s+-?\d+(?:\.\d+)?px\s+-?\d+(?:\.\d+)?px\s+-?\d+(?:\.\d+)?px\s+-?\d+(?:\.\d+)?px(?:\s+inset)?/g) || [];
  for (const sh of shadows) {
    if (/inset/.test(sh)) continue;
    const c = parse(sh);
    const nums = sh.match(/-?\d+(?:\.\d+)?px/g).map((v) => parseFloat(v));
    const spread = nums[3];
    if (c && c.a > 0 && spread > 0) rings.push({ kind: "shadow", width: spread, contrast: ratio(c, bg) });
  }
  const ring = rings.sort((a, b) => b.width - a.width)[0] || null;
  // Fokus di dalam kontrol gabungan (focus-within) dihitung bila leluhur punya cincin
  let viaAncestor = false;
  if (!ring) {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if ((ps.outlineStyle !== "none" && parseFloat(ps.outlineWidth) > 0) || (ps.boxShadow !== "none" && /rgb/.test(ps.boxShadow) && p.matches(":focus-within"))) {
        viaAncestor = true;
        break;
      }
    }
  }

  // Tidak tertutup elemen lain (WCAG 2.4.11): titik tengah di dalam viewport harus mengenai elemen itu
  let obscured = false;
  const cx = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
  const cy = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
  if (r.width > 0 && r.height > 0) {
    const top = document.elementFromPoint(cx, cy);
    obscured = Boolean(top) && top !== el && !el.contains(top) && !top.contains(el);
  }
  const name = (el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.getAttribute("name") || "").trim().replace(/\s+/g, " ").slice(0, 40);
  return {
    ok: Boolean(ring) || viaAncestor,
    tag: el.tagName.toLowerCase(),
    type: el.tagName === "INPUT" ? (el.getAttribute("type") || "text").toLowerCase() : "",
    role: el.getAttribute("role") || "",
    name,
    href: el.getAttribute("href") || "",
    id: el.id || "",
    // <main> adalah wadah gulir aplikasi (bukan window): tambahkan scrollTop-nya supaya posisi tetap unik
    x: Math.round(r.left + window.scrollX + (document.querySelector("main")?.scrollLeft ?? 0)),
    y: Math.round(r.top + window.scrollY + (document.querySelector("main")?.scrollTop ?? 0)),
    ringWidth: ring ? ring.width : 0,
    ringContrast: ring ? Math.round(ring.contrast * 100) / 100 : 0,
    viaAncestor,
    obscured,
    inView: r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth,
  };
}

/** Elemen dialog yang sedang terbuka (untuk pemeriksaan Escape dan pengembalian fokus). */
export function openDialogInfo() {
  const sel = "[role=dialog], [role=alertdialog], dialog[open]";
  const dlg = [...document.querySelectorAll(sel)].find((d) => {
    const s = getComputedStyle(d);
    const r = d.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
  });
  if (!dlg) return null;
  const labelledBy = dlg.getAttribute("aria-labelledby");
  const labelEl = labelledBy ? document.getElementById(labelledBy) : null;
  const heading = dlg.querySelector("h1, h2, h3, [role=heading]");
  const name = (dlg.getAttribute("aria-label") || (labelEl && labelEl.innerText) || (heading && heading.innerText) || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const buttons = [...dlg.querySelectorAll("button")].map((b) => (b.innerText || b.getAttribute("aria-label") || "").trim());
  return { name, role: dlg.getAttribute("role") || dlg.tagName.toLowerCase(), buttons, modal: dlg.getAttribute("aria-modal") === "true" || dlg.tagName === "DIALOG" };
}
