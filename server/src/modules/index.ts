/**
 * /api/v1: typed domain modules (strangler target, docs/self-hosting/ARCHITECTURE.md).
 *
 * Each module lives in src/modules/<domain>/ as
 *   <name>.schema.ts      request/response JSON schema (validated by Fastify/AJV) + TS types
 *   <name>.routes.ts      HTTP: auth, headers, status codes
 *   <name>.service.ts     business rules and the transaction (modules/shared/db.ts)
 *   <name>.repository.ts  Drizzle queries, always scoped by restaurant_id
 * and registers its routes here.
 */
import type { FastifyInstance } from "fastify";
import { posSalesRoutes } from "./pos/sales.routes.js";
import { posSalesAdminRoutes } from "./pos/sales-admin.routes.js";
import { posChecksRoutes } from "./pos/checks.routes.js";
import { creditRoutes } from "./credit/credit.routes.js";
import { zatcaRoutes } from "./zatca/zatca.routes.js";
import { ledgerRoutes } from "./ledger/ledger.routes.js";
import { bankRoutes } from "./bank/bank.routes.js";
import { accountRoutes } from "./account/account.routes.js";
import { closeRoutes } from "./close/close.routes.js";
import { approvalsRoutes } from "./approvals/approvals.routes.js";
import { healthRoutes } from "./health/health.routes.js";
import { partnerRoutes } from "./partner/partner.routes.js";
import { accountingAlertsRoutes } from "./accounting-alerts/accounting-alerts.routes.js";

export async function apiV1Routes(app: FastifyInstance) {
  await app.register(posSalesRoutes);
  await app.register(posSalesAdminRoutes);
  await app.register(posChecksRoutes);
  await app.register(creditRoutes);
  await app.register(zatcaRoutes);
  await app.register(ledgerRoutes);
  await app.register(bankRoutes);
  await app.register(accountRoutes);
  await app.register(closeRoutes);
  await app.register(approvalsRoutes);
  await app.register(healthRoutes);
  await app.register(partnerRoutes);
  await app.register(accountingAlertsRoutes);
}
