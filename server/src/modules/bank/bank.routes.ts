/**
 * Bank reconciliation routes (rules in bank.service.ts).
 *
 * 400 validation / totals_differ / not_a_bank_account / no_difference / vat_money_in / no_input_vat_account,
 * 401 no token, 403 role/restaurant/adjustment_needs_owner, 404 not in this business,
 * 409 account_already_linked | statement_line_taken | ledger_line_taken | period_reconciled | already_reconciled |
 *     unmatched_lines | statement_mismatch | out_of_balance | match_undone | not_ignored | account_inactive
 */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import {
  createAccountBody, idParams, ignoreBody, importBody, linesQuery, matchBody, reconcileBody, reconciliationQuery,
  restaurantBody, restaurantQuery, updateAccountBody, postFromLineBody, cardPayoutBody, type CardPayoutInput,
  type CreateAccountInput, type IgnoreInput, type ImportInput, type LinesQuery, type MatchInput, type PostFromLineInput, type ReconcileInput,
  type UpdateAccountInput,
} from "./bank.schema.js";
import {
  cardPayoutSuggestion, confirmExact, createAccount, recordCardPayout, createMatch, importStatement, ledgerLines, listAccounts, postFromLine, reconcile, reconciliation,
  setIgnored, statementLines, suggestions, undoMatch, updateAccount,
} from "./bank.service.js";

type Id = { Params: { id: string } };
type R = { restaurantId: string };

export async function bankRoutes(app: FastifyInstance) {
  const config = { rateLimit: { max: 120, timeWindow: "1 minute" } };
  const importConfig = { rateLimit: { max: 20, timeWindow: "1 minute" } };

  app.get<{ Querystring: R }>("/bank/accounts", { schema: { querystring: restaurantQuery }, config },
    async (req) => listAccounts(req.query.restaurantId, await requireUser(req)));

  app.post<{ Body: CreateAccountInput }>("/bank/accounts", { schema: { body: createAccountBody }, config },
    async (req, reply) => reply.code(201).send(await createAccount(req.body, await requireUser(req))));

  app.patch<Id & { Body: UpdateAccountInput }>("/bank/accounts/:id", { schema: { params: idParams, body: updateAccountBody }, config },
    async (req) => updateAccount(req.params.id, req.body, await requireUser(req)));

  app.post<Id & { Body: ImportInput }>("/bank/accounts/:id/statements",
    { schema: { params: idParams, body: importBody }, config: importConfig, bodyLimit: 4 * 1024 * 1024 },
    async (req, reply) => reply.code(201).send(await importStatement(req.params.id, req.body, await requireUser(req))));

  app.get<Id & { Querystring: LinesQuery }>("/bank/accounts/:id/statement-lines", { schema: { params: idParams, querystring: linesQuery }, config },
    async (req) => statementLines(req.params.id, req.query, await requireUser(req)));

  app.get<Id & { Querystring: LinesQuery }>("/bank/accounts/:id/ledger-lines", { schema: { params: idParams, querystring: linesQuery }, config },
    async (req) => ledgerLines(req.params.id, req.query, await requireUser(req)));

  app.post<{ Body: MatchInput }>("/bank/matches", { schema: { body: matchBody }, config },
    async (req, reply) => reply.code(201).send(await createMatch(req.body, await requireUser(req))));

  app.post<Id & { Body: R }>("/bank/matches/:id/undo", { schema: { params: idParams, body: restaurantBody }, config },
    async (req) => undoMatch(req.params.id, req.body.restaurantId, await requireUser(req)));

  app.post<Id & { Body: IgnoreInput }>("/bank/statement-lines/:id/ignore", { schema: { params: idParams, body: ignoreBody }, config },
    async (req) => setIgnored(req.params.id, req.body, true, await requireUser(req)));

  app.post<Id & { Body: R }>("/bank/statement-lines/:id/unignore", { schema: { params: idParams, body: restaurantBody }, config },
    async (req) => setIgnored(req.params.id, req.body, false, await requireUser(req)));

  app.get<Id & { Querystring: R }>("/bank/accounts/:id/suggestions", { schema: { params: idParams, querystring: restaurantQuery }, config },
    async (req) => suggestions(req.params.id, req.query.restaurantId, await requireUser(req)));

  app.post<Id & { Body: R }>("/bank/accounts/:id/confirm-exact", { schema: { params: idParams, body: restaurantBody }, config },
    async (req) => confirmExact(req.params.id, req.body.restaurantId, await requireUser(req)));

  app.post<Id & { Body: PostFromLineInput }>("/bank/statement-lines/:id/post", { schema: { params: idParams, body: postFromLineBody }, config },
    async (req, reply) => reply.code(201).send(await postFromLine(req.params.id, req.body, await requireUser(req))));

  app.get<Id & { Querystring: R }>("/bank/statement-lines/:id/card-payout", { schema: { params: idParams, querystring: restaurantQuery }, config },
    async (req) => cardPayoutSuggestion(req.params.id, req.query.restaurantId, await requireUser(req)));

  app.post<Id & { Body: CardPayoutInput }>("/bank/statement-lines/:id/card-payout", { schema: { params: idParams, body: cardPayoutBody }, config },
    async (req, reply) => reply.code(201).send(await recordCardPayout(req.params.id, req.body, await requireUser(req))));

  app.get<Id & { Querystring: { restaurantId: string; asOf?: string } }>("/bank/accounts/:id/reconciliation",
    { schema: { params: idParams, querystring: reconciliationQuery }, config },
    async (req) => reconciliation(req.params.id, req.query, await requireUser(req)));

  app.post<Id & { Body: ReconcileInput }>("/bank/accounts/:id/reconcile", { schema: { params: idParams, body: reconcileBody }, config },
    async (req, reply) => reply.code(201).send(await reconcile(req.params.id, req.body, await requireUser(req))));
}
