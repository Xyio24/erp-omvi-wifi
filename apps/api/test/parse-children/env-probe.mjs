// Anak uji: melaporkan nama variabel lingkungan yang diterimanya (lewat kolom `detail` galat), tanpa nilainya.
process.once("message", () => {
  const names = Object.keys(process.env).sort();
  process.send({ ok: false, code: "parse_aborted", detail: JSON.stringify(names) }, undefined, undefined, () => process.exit(0));
});
