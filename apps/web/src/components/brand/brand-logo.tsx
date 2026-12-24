import { useState } from "react";
import { cn } from "../../lib/cn";
import { MARK, MARK_VIEWBOX, WORDMARK } from "./mark";

/**
 * Logo merek. Bila perusahaan sudah mengunggah logo (Pengaturan), `logoUrl` dipakai; bila belum ada, gagal
 * dimuat, atau endpoint belum tersedia, tampil tanda PROTOTYPE (owner A4, 17 Dec 2026) dari ./mark.
 *
 * Varian:
 * - shell: tanda 28px + wordmark, untuk bilah atas kerangka staf dan portal.
 * - header: tanda 40px + wordmark text-xl, untuk halaman login dan halaman publik.
 * - pwa: tanda saja 64px (layar pembuka/instal).
 * - receipt-a5: logo kuitansi A5 dalam kotak tetap 112x64, tanpa wordmark (nama perusahaan sudah dicetak di sebelahnya).
 * - receipt-58: logo struk 58 mm dalam kotak tetap 30mm x 36px, abu-abu kontras tinggi agar terbaca di printer termal.
 */
export type BrandLogoVariant = "shell" | "header" | "pwa" | "receipt-a5" | "receipt-58";

export interface BrandLogoProps {
  variant?: BrandLogoVariant;
  /** URL logo unggahan (dari useBrand() atau data kuitansi). null/undefined = tanda prototipe. */
  logoUrl?: string | null;
  /** Nama perusahaan untuk alt teks dan wordmark; bawaan "OMVI NET". */
  name?: string;
  /** Sembunyikan wordmark (mis. bilah sempit di ponsel). */
  markOnly?: boolean;
  className?: string;
}

const MARK_SIZE: Record<BrandLogoVariant, number> = {
  shell: 28,
  header: 40,
  pwa: 64,
  "receipt-a5": 64,
  "receipt-58": 36,
};

/**
 * Ukuran kotak gambar logo unggahan: atribut width/height di bawah harus sama dengan kelas di IMG_CLASS. Kotak
 * kuitansi tetap (tidak w-auto) supaya lebar kepala kuitansi sama sebelum dan sesudah gambar dimuat; kalau tidak,
 * blok KUITANSI di kanan membungkus ke baris bawah saat logo tiba dan seluruh isi turun 68px (gerbang v2b F1, CLS 0.155).
 * Logo lebar mengisi kotak dengan rasio aslinya (object-contain), logo persegi menempel di kiri.
 */
const IMG_BOX: Record<BrandLogoVariant, { width: number; height: number }> = {
  shell: { width: 28, height: 28 },
  header: { width: 40, height: 40 },
  pwa: { width: 64, height: 64 },
  "receipt-a5": { width: 112, height: 64 },
  "receipt-58": { width: 113, height: 36 },
};

const IMG_CLASS: Record<BrandLogoVariant, string> = {
  shell: "h-7 w-auto max-w-32 object-contain",
  header: "h-10 w-auto max-w-40 object-contain",
  pwa: "size-16 object-contain",
  "receipt-a5": "h-16 w-28 shrink-0 object-contain object-left",
  "receipt-58": "mx-auto h-9 w-[30mm] object-contain grayscale contrast-150 print:grayscale",
};

/** Tanda prototipe sebagai SVG inline; warna lewat kelas token (tanpa heksadesimal di TSX). */
export function BrandMark({ size = 28, className, title }: { size?: number; className?: string; title?: string }) {
  const v = MARK_VIEWBOX;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${v} ${v}`}
      className={cn("shrink-0", className)}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <rect width={v} height={v} rx={MARK.tileRadius} className="fill-ink" />
      <path d={MARK.line.d} strokeWidth={MARK.line.width} strokeLinecap="round" fill="none" className="stroke-surface" />
      {MARK.hops.map((h) => (
        <circle key={`${h.cx}-${h.cy}`} cx={h.cx} cy={h.cy} r={h.r} className="fill-surface" />
      ))}
      <circle cx={MARK.end.cx} cy={MARK.end.cy} r={MARK.end.r} strokeWidth={MARK.end.ring} className="fill-primary stroke-surface" />
    </svg>
  );
}

export function BrandLogo({ variant = "shell", logoUrl, name, markOnly, className }: BrandLogoProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const label = name?.trim() || WORDMARK;
  const isReceipt = variant === "receipt-a5" || variant === "receipt-58";
  const showWordmark = !markOnly && !isReceipt && variant !== "pwa";

  if (logoUrl && failedUrl !== logoUrl) {
    const box = IMG_BOX[variant];
    return (
      // receipt-a5: wadah tidak boleh mengecil di bawah gambar (min-w-0 memungkinkannya), kalau tidak gambar yang
      // shrink-0 meluap ke kolom nama perusahaan di sebelahnya (gerbang v2b F2: menimpa 13px di 360px)
      <span className={cn("inline-flex min-w-0 items-center gap-2", variant === "receipt-a5" && "shrink-0", className)}>
        <img
          src={logoUrl}
          alt={isReceipt || !showWordmark ? `Logo ${label}` : ""}
          width={box.width}
          height={box.height}
          decoding="async"
          className={IMG_CLASS[variant]}
          onError={() => setFailedUrl(logoUrl)}
        />
        {showWordmark && <Wordmark variant={variant} text={label} />}
      </span>
    );
  }

  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", variant === "receipt-58" && "mx-auto grayscale", variant === "receipt-a5" && "shrink-0", className)}>
      <BrandMark size={MARK_SIZE[variant]} title={showWordmark ? undefined : `Logo ${label}`} />
      {showWordmark && <Wordmark variant={variant} text={label} />}
    </span>
  );
}

function Wordmark({ variant, text }: { variant: BrandLogoVariant; text: string }) {
  return (
    // min-w-0: nama perusahaan panjang tidak keluar dari bilah 248px atau bilah atas HP. Bilah menu boleh dua baris
    // (nama lengkap tetap terbaca di sidebar 248px; gerbang v3), kepala publik satu baris dengan elipsis; title memuat nama penuh.
    <span
      title={text}
      className={cn("min-w-0 font-semibold tracking-tight text-ink", variant === "header" ? "truncate text-xl" : "line-clamp-2 text-base leading-tight [overflow-wrap:anywhere]")}
    >
      {text}
    </span>
  );
}
