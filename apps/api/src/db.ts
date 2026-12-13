import { createDb } from "@omvi/db";
import { env } from "./env";

export const { db, pool } = createDb({ url: env.DATABASE_URL, applicationName: "omvi-api" });
