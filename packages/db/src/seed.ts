import "./load-env";
import { createDb } from "./index";
import { seedDatabase } from "./seed-data";

const { db, pool } = createDb({ max: 1, applicationName: "omvi-seed" });
try {
  await seedDatabase(db);
  console.log("Seed selesai.");
} finally {
  await pool.end();
}
