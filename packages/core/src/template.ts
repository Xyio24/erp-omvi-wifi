/**
 * Mesin template pesan sederhana: {{variabel}} diganti nilai. Tanpa logika/eval supaya aman
 * diedit oleh admin dari menu Template Pesan.
 */
const VAR = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export type TemplateValues = Record<string, string | number | null | undefined>;

export interface RenderResult {
  text: string;
  /** Variabel yang ada di template tapi tidak diberi nilai. */
  missing: string[];
}

export interface RenderOptions {
  /** "keep" = biarkan {{x}} apa adanya (untuk preview), "empty" = ganti string kosong. */
  onMissing?: "keep" | "empty";
}

export function renderTemplate(body: string, values: TemplateValues, opts: RenderOptions = {}): RenderResult {
  const missing = new Set<string>();
  const text = body.replace(VAR, (whole, key: string) => {
    const v = values[key];
    if (v === undefined || v === null || v === "") {
      missing.add(key);
      return opts.onMissing === "empty" ? "" : whole;
    }
    return String(v);
  });
  return { text, missing: [...missing] };
}

/** Daftar variabel unik yang dipakai sebuah template (untuk validasi di editor). */
export function extractTemplateVariables(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(VAR)) out.add(m[1]!);
  return [...out];
}

/** Variabel di template yang tidak dikenal oleh definisi (typo di editor). */
export function unknownTemplateVariables(body: string, allowed: readonly string[]): string[] {
  const set = new Set(allowed);
  return extractTemplateVariables(body).filter((v) => !set.has(v));
}
