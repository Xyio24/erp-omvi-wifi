import "./load-env";
import { createDb } from "./index";
import { runMigrations } from "./migrator";

const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate" });
try {
  await runMigrations(db);
  console.log("Migrasi selesai.");
} finally {
  await pool.end();
}
