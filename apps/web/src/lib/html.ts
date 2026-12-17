/**
 * Escape teks dinamis (nama pelanggan, paket, area, kode) sebelum dimasukkan ke string HTML: formatter tooltip
 * ECharts dan popup MapLibre dirender sebagai innerHTML.
 */
export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
