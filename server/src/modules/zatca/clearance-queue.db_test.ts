/** Saving a signed invoice queues it for ZATCA (npm run test:db), in rolled-back transactions. */
import { after, test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { closeModuleDb, moduleSql } from "../shared/db.js";

after(() => closeModuleDb());
const ROLLBACK = new Error("rollback");

test("a signed invoice is saved and queued until ZATCA accepts it", async (t) => {
  const [sale] = await moduleSql<{ id: string; tenant_id: string }[]>`
    select s.id, r.tenant_id from public.sales_transactions s join public.restaurants r on r.id = s.restaurant_id
     where s.voided_at is null and s.voids_transaction_id is null limit 1`;
  if (!sale) return t.skip("no local fixture");
  await moduleSql.begin(async (tx) => {
    const queue = async () => [...(await tx`select tenant_id, last_status from public.zatca_clearance_queue where sales_transaction_id = ${sale.id}`)].map((q) => ({ ...q }));
    await tx`update public.sales_transactions set zatca_clearance_status = 'PENDING' where id = ${sale.id}`;
    strictEqual((await queue()).length, 0);
    const [saved] = await tx`update public.sales_transactions set zatca_signed_xml_url = 'https://example.test/signed.xml' where id = ${sale.id} returning zatca_signed_xml_url as url`;
    strictEqual(saved.url, "https://example.test/signed.xml");
    deepStrictEqual(await queue(), [{ tenant_id: sale.tenant_id, last_status: "PENDING" }]);
    await tx`update public.sales_transactions set zatca_clearance_status = 'REJECTED' where id = ${sale.id}`;
    deepStrictEqual(await queue(), [{ tenant_id: sale.tenant_id, last_status: "REJECTED" }]);
    await tx`update public.sales_transactions set zatca_clearance_status = 'REPORTED' where id = ${sale.id}`;
    strictEqual((await queue()).length, 0);
    throw ROLLBACK;
  }).catch((e) => { if (e !== ROLLBACK) throw e; });
});
