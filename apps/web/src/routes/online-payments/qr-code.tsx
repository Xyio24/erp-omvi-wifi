/** Gambar QR dari teks QRIS (EMV) sebagai SVG; digambar dari matriks modul, tanpa innerHTML. */
import { encode } from "uqr";
import { useMemo } from "react";

export function QrCode({ text, size = 224 }: { text: string; size?: number }) {
  const matrix = useMemo(() => {
    try {
      return encode(text, { ecc: "M", border: 2 }).data;
    } catch {
      return null;
    }
  }, [text]);
  if (!matrix) return <p className="text-sm text-danger">Kode QR terlalu panjang untuk digambar. Salin teksnya.</p>;
  const n = matrix.length;
  const cells: string[] = [];
  matrix.forEach((row, y) =>
    row.forEach((on, x) => {
      if (on) cells.push(`M${x} ${y}h1v1h-1z`);
    }),
  );
  // Modul memakai warna teks (token ink) di atas putih: kontras pemindai tetap tinggi tanpa hex di TSX
  return (
    <svg role="img" aria-label="Kode QRIS" viewBox={`0 0 ${n} ${n}`} width={size} height={size} shapeRendering="crispEdges" className="rounded-chip border border-outline bg-surface text-ink">
      <path d={cells.join("")} fill="currentColor" />
    </svg>
  );
}
