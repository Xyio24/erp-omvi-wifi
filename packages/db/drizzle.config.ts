import { existsSync } from "node:fs";
import { defineConfig } from "drizzle-kit";

if (existsSync("../../.env")) process.loadEnvFile("../../.env");

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL belum diatur. Salin .env.example ke .env lalu isi kredensial database.");

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  casing: "snake_case",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
  // Tabel milik ekstensi PostGIS/Timescale tidak dikelola drizzle-kit
  extensionsFilters: ["postgis"],
});
