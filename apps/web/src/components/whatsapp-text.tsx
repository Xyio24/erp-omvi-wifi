import type { ReactNode } from "react";

/**
 * Render format WhatsApp (*tebal*, _miring_, ~coret~, ```mono```) tanpa innerHTML, jadi teks dari
 * pengguna tidak pernah dieksekusi sebagai HTML. Variabel {{...}} yang belum terisi disorot kuning.
 */
export function WhatsAppText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /```([\s\S]+?)```|\*([^*\n]+)\*|_([^_\n]+)_|~([^~\n]+)~|(\{\{\s*[a-zA-Z0-9_]+\s*\}\})/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const k = i++;
    if (m[1] !== undefined) parts.push(<code key={k} className="font-mono">{m[1]}</code>);
    else if (m[2] !== undefined) parts.push(<strong key={k}>{m[2]}</strong>);
    else if (m[3] !== undefined) parts.push(<em key={k}>{m[3]}</em>);
    else if (m[4] !== undefined) parts.push(<s key={k}>{m[4]}</s>);
    else parts.push(<mark key={k} className="rounded-chip bg-warning-tint px-0.5 text-warning-strong">{m[5]}</mark>);
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/**
 * Gelembung chat WhatsApp untuk pratinjau pesan. Hanya token desain (A3: tanpa warna lepas): bingkai tonal
 * surface-sunken dan gelembung putih padat yang terpisah dari bingkai oleh warna, tanpa bayangan (peta bayangan 2.7).
 */
export function WhatsAppBubble({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`rounded-control bg-surface-sunken p-3 ${className ?? ""}`}>
      <div className="whitespace-pre-wrap break-words rounded-control rounded-tl-none bg-surface px-3 py-2 text-sm leading-relaxed text-ink">
        <WhatsAppText text={text} />
      </div>
    </div>
  );
}
