// Anak uji: membalas setelah 300 ms dengan waktu mulai dan selesainya (di `sheetNames`), untuk menguji antrean satu per satu.
process.once("message", () => {
  const start = Date.now();
  setTimeout(() => {
    const end = Date.now();
    process.send({ ok: true, workbook: { sheets: new Map() }, cells: 0, sheetNames: [String(start), String(end)] }, undefined, undefined, () => process.exit(0));
  }, 300);
});
