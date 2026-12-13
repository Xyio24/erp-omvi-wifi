import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Muat `.env` di root repo (variabel yang sudah ada di environment tidak ditimpa). */
const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
