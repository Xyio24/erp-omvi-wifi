// Anak uji: menghabiskan heap (dibatasi --max-old-space-size oleh pemanggil) sampai prosesnya mati.
process.once("message", () => {
  const keep = [];
  for (;;) keep.push(new Array(500_000).fill(keep.length + 0.5));
});
