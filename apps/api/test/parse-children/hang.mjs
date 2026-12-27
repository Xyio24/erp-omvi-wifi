// Anak uji: menulis PID-nya lalu tidak pernah membalas. Tes memastikan anak ini dihentikan paksa setelah batas waktu.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

writeFileSync(join(tmpdir(), "omvi-impor-uji-gantung.pid"), String(process.pid));
process.once("message", () => {
  setInterval(() => {}, 1000);
});
