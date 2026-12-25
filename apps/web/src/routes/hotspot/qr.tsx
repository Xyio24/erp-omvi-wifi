/** QR kode dari teks (tautan login hotspot). Digambar sebagai SVG dari matriks modul, tanpa innerHTML. */
import { encode } from "uqr";
import { useMemo } from "react";

export function QrCode({ text, size = 72, label }: { text: string; size?: number; label: string }) {
  const path = useMemo(() => {
    const { data } = encode(text, { ecc: "M", border: 0 });
    const parts: string[] = [];
    data.forEach((row, y) => {
      let x = 0;
      while (x < row.length) {
        if (!row[x]) {
          x++;
          continue;
        }
        const start = x;
        while (x < row.length && row[x]) x++;
        parts.push(`M${start} ${y}h${x - start}v1h-${x - start}z`);
      }
    });
    return { d: parts.join(""), n: data.length };
  }, [text]);
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${path.n} ${path.n}`} shapeRendering="crispEdges">
      {/* Token, bukan heksadesimal: putih + ink (#111827, 17,74:1) tetap terbaca pemindai QR dan pencetak */}
      <rect width={path.n} height={path.n} className="fill-surface" />
      <path d={path.d} className="fill-ink" />
    </svg>
  );
}
