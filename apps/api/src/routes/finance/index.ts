/**
 * Modul Keuangan (/api/finance): pengganti workbook "LOG UANG WIFI".
 * Hak akses per route dijelaskan di ./shared.ts.
 */
import { Hono } from "hono";
import type { AuthedEnv } from "../../types";
import { accountRoutes } from "./accounts";
import { advanceRoutes } from "./advances";
import { categoryRoutes } from "./categories";
import { commissionRoutes } from "./commissions";
import { reportRoutes } from "./reports";
import { depositRoutes, summaryRoutes, transactionRoutes, transferRoutes } from "./transactions";

export const financeRoutes = new Hono<AuthedEnv>()
  .route("/summary", summaryRoutes)
  .route("/accounts", accountRoutes)
  .route("/categories", categoryRoutes)
  .route("/transactions", transactionRoutes)
  .route("/transfers", transferRoutes)
  .route("/cashier-deposits", depositRoutes)
  .route("/commissions", commissionRoutes)
  .route("/advances", advanceRoutes)
  .route("/reports", reportRoutes);
