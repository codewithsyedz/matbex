/**
 * Tenant isolation test: can one business's owner reach another business's rows?
 *
 * For every public table with a tenant_id or restaurant_id that signed-in users have any rights
 * on, this plants a row for business B and then, as the OWNER of business A (the strongest
 * ordinary role, with MFA), tries to read, update, delete and insert B's rows. It acts the way
 * PostgREST does: SET ROLE authenticated + request.jwt.claims. B's owner must be able to read
 * B's row wherever A's result is to mean anything; tables nobody can read are counted apart.
 *
 * Only RLS and grants are under test, so triggers and foreign keys are off and CHECK / NOT NULL
 * constraints are dropped, all inside ONE transaction that is always rolled back. That takes
 * exclusive locks on every table: it refuses to run anywhere but localhost.
 *
 *   node --env-file-if-exists=.env db/check-tenant-isolation.mjs [--verbose]
 *
 * A finding fails the run unless it is in ALLOWED with the reason it is intended.
 */
import { randomUUID } from "node:crypto";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is not set"); process.exit(1); }
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) {
  console.error("Refusing to run: this test locks every table and only runs against localhost.");
  process.exit(1);
}
const verbose = process.argv.includes("--verbose");

/** "table:operation" -> why another business may do this. Keep it short and justified. */
const ALLOWED = {
  "client_errors:insert": "browser error reports, insert-only (also allowed in check-rls.mjs)",
  "tenant_applications:insert": "public signup form, insert-only (also allowed in check-rls.mjs)",
};

const sql = postgres(url, { max: 1, onnotice: () => {} });
const ROLLBACK = new Error("rollback");
const q = (n) => `"${n.replace(/"/g, '""')}"`;
const findings = [];
const notTested = [];
const stats = { tables: 0, readMeaningful: 0, readUnreadable: 0, writesTried: 0 };

/** A literal for a column that must have a value (primary key parts). */
function valueFor(c, i) {
  if (c.type === "uuid") return randomUUID();
  if (/int|numeric|double|real/.test(c.type)) return String(900000000 + i);
  if (c.type === "boolean") return "true";
  if (c.type === "date") return "2001-01-01";
  if (/timestamp/.test(c.type)) return "2001-01-01T00:00:00Z";
  if (/json/.test(c.type)) return "{}";
  return `iso${i}`;
}

try {
  await sql.begin(async (tx) => {
    const [su] = await tx`select rolsuper from pg_roles where rolname = current_user`;
    if (!su?.rolsuper) throw new Error("needs a superuser connection (local or CI database)");
    await tx.unsafe("set local session_replication_role = replica; set local lock_timeout = '20s'");

    const tables = await tx`
      select c.oid, c.relname as name, c.relkind::text as kind,
             bool_or(a.attname = 'tenant_id') as tenant, bool_or(a.attname = 'restaurant_id') as restaurant
        from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and a.attname in ('tenant_id', 'restaurant_id')
         and not c.relispartition
       group by 1, 2, 3 order by 2`;
    const base = ["tenants", "restaurants", "profiles", "user_tenant_roles", "user_roles", "branches"];
    const all = [...new Set([...base, ...tables.map((t) => t.name)])];

    for (const name of all) {
      for (const c of await tx`select conname from pg_constraint where conrelid = ${`public.${q(name)}`}::regclass and contype = 'c'`) {
        await tx.unsafe(`alter table public.${q(name)} drop constraint ${q(c.conname)} cascade`);
      }
      const cols = await tx`
        select a.attname from pg_attribute a where a.attrelid = ${`public.${q(name)}`}::regclass and a.attnum > 0 and not a.attisdropped
           and a.attnotnull and a.attidentity = '' and a.attgenerated = ''
           and not exists (select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey))`;
      for (const c of cols) await tx.unsafe(`alter table public.${q(name)} alter column ${q(c.attname)} drop not null`);
    }

    const make = async (label) => {
      const b = { label, tenant: randomUUID(), restaurant: randomUUID(), branch: randomUUID(), user: randomUUID() };
      await tx`insert into public.tenants (id, name) values (${b.tenant}, ${`iso ${label}`})`;
      await tx`insert into public.restaurants (id, tenant_id, name) values (${b.restaurant}, ${b.tenant}, ${`iso ${label}`})`;
      await tx`insert into public.branches (id, restaurant_id, name) values (${b.branch}, ${b.restaurant}, ${`iso ${label}`})`;
      await tx`insert into auth.users (id, email) values (${b.user}, ${`${b.user}@isolation.test`})`;
      await tx`insert into public.profiles (id, tenant_id, restaurant_id) values (${b.user}, ${b.tenant}, ${b.restaurant})
               on conflict (id) do update set tenant_id = excluded.tenant_id, restaurant_id = excluded.restaurant_id`;
      await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${b.user}, ${b.tenant}, 'owner')`;
      await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${b.user}, ${b.restaurant}, 'owner')`;
      return b;
    };
    const A = await make("A");
    const B = await make("B");

    /** Runs `fn` as that business's owner, always undoing it. Returns {value} or {error}. */
    const asOwner = async (who, fn) => {
      let out;
      await tx.savepoint(async (sp) => {
        await sp`select set_config('request.jwt.claims', ${JSON.stringify({ sub: who.user, role: "authenticated", aal: "aal2" })}, true),
                        set_config('request.jwt.claim.sub', ${who.user}, true)`;
        await sp.unsafe("set local role authenticated");
        out = { value: await fn(sp) };
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) out = { error: e }; });
      return out;
    };

    // The harness itself must work: each owner is who the database thinks they are.
    for (const [me, other] of [[A, B], [B, A]]) {
      const r = await asOwner(me, (sp) => sp`
        select auth.uid() = ${me.user}::uuid as uid, public.user_belongs_to_tenant(auth.uid(), ${me.tenant}::uuid) as mine,
               public.user_belongs_to_tenant(auth.uid(), ${other.tenant}::uuid) as theirs, public.is_superadmin(auth.uid()) as super`);
      const v = r.value?.[0];
      if (!v?.uid || !v.mine || v.theirs || v.super) throw new Error(`harness broken for ${me.label}: ${r.error?.message ?? JSON.stringify(v)}`);
    }

    let n = 0;
    for (const t of tables) {
      const grants = new Set((await tx`
        select p from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
         where has_table_privilege('authenticated', ${t.oid}::oid, p) or (p <> 'DELETE' and has_any_column_privilege('authenticated', ${t.oid}::oid, p))`).map((r) => r.p));
      if (!grants.size) continue;
      stats.tables++;
      const cols = await tx`
        select a.attname as name, format_type(a.atttypid, null) as type, a.attgenerated <> '' as generated, a.attidentity <> '' as identity,
               coalesce(a.attnum = any(i.indkey), false) as pk, ty.typtype::text as typtype,
               (select e.enumlabel from pg_enum e where e.enumtypid = a.atttypid order by e.enumsortorder limit 1) as enum
          from pg_attribute a join pg_type ty on ty.oid = a.atttypid left join pg_index i on i.indrelid = a.attrelid and i.indisprimary
         where a.attrelid = ${t.oid} and a.attnum > 0 and not a.attisdropped`;
      const row = (b) => {
        const v = {};
        for (const c of cols) {
          if (c.generated) continue;
          if (c.name === "tenant_id") v[c.name] = b.tenant;
          else if (c.name === "restaurant_id") v[c.name] = b.restaurant;
          else if (c.name === "branch_id" && c.type === "uuid") v[c.name] = b.branch;
          else if (c.pk) v[c.name] = c.enum ?? valueFor(c, ++n);
        }
        return v;
      };
      const insertSql = (v) => {
        const k = Object.keys(v);
        return [`insert into public.${q(t.name)} (${k.map(q).join(",")}) overriding system value values (${k.map((_, i) => `$${i + 1}`).join(",")})`, k.map((x) => v[x])];
      };
      const scope = t.tenant ? ["tenant_id", B.tenant] : ["restaurant_id", B.restaurant];
      const where = `${q(scope[0])}::text = $1`;

      let seeded = null;
      await tx.savepoint(async (sp) => { const [s, p] = insertSql(row(B)); await sp.unsafe(s, p); }).catch((e) => { seeded = e; });
      if (seeded) {
        const [{ c }] = await tx.unsafe(`select count(*)::int as c from public.${q(t.name)} where ${where}`, [scope[1]]);
        if (!c) { notTested.push(`${t.name}: could not plant a row (${seeded.message})`); continue; }
      }
      const add = (op, detail) => {
        const key = `${t.name}:${op}`;
        if (!ALLOWED[key]) findings.push(`${key} ${detail}`);
        else if (verbose) console.log(`allowed ${key}: ${ALLOWED[key]}`);
      };
      const denied = (e) => e.code === "42501";

      if (grants.has("SELECT")) {
        const read = (who) => asOwner(who, async (sp) => (await sp.unsafe(`select 1 from public.${q(t.name)} where ${where} limit 1`, [scope[1]])).length);
        const a = await read(A);
        const b = await read(B);
        if (a.error && !denied(a.error)) notTested.push(`${t.name}:read (${a.error.message})`);
        else if (a.value) add("read", "A's owner reads B's row");
        if (b.value) stats.readMeaningful++; // the positive control
        else { stats.readUnreadable++; if (verbose) console.log(`unreadable even to its own owner: ${t.name}${b.error ? ` (${b.error.message})` : ""}`); }
      }
      // Writes name B's rows, as a browser would (id=eq...). Triggers are off, so this is RLS alone.
      const setCol = cols.find((c) => !c.generated && !c.identity && !c.pk && !["tenant_id", "restaurant_id", "branch_id"].includes(c.name)) ?? cols.find((c) => c.name === scope[0]);
      for (const [op, priv, stmt] of [
        ["update", "UPDATE", `update public.${q(t.name)} set ${q(setCol.name)} = ${q(setCol.name)} where ${where}`],
        ["delete", "DELETE", `delete from public.${q(t.name)} where ${where}`],
      ]) {
        if (!grants.has(priv)) continue;
        stats.writesTried++;
        const r = await asOwner(A, async (sp) => (await sp.unsafe(stmt, [scope[1]])).count);
        if (r.error && !denied(r.error)) notTested.push(`${t.name}:${op} (${r.error.message})`);
        else if (r.value) add(op, "A's owner changes B's row");
      }
      if (grants.has("INSERT")) {
        stats.writesTried++;
        const [s, p] = insertSql(row(B));
        const r = await asOwner(A, async (sp) => { await sp.unsafe(s, p); return 1; });
        if (r.value) add("insert", "A's owner adds a row to B's business");
        else if (!denied(r.error) && r.error.code !== "23505") notTested.push(`${t.name}:insert (${r.error.message})`);
        else if (r.error.code === "23505") notTested.push(`${t.name}:insert reached a unique index, so RLS let it through or was not checked first`);
      }
    }
    throw ROLLBACK;
  });
} catch (e) {
  if (e !== ROLLBACK) { console.error("tenant isolation test could not run:", e.message); await sql.end(); process.exit(1); }
}
await sql.end();

console.log(`tables: ${stats.tables}; tables where B's owner reads B's row (so A seeing nothing means something): ${stats.readMeaningful}; unreadable to both: ${stats.readUnreadable}; write attempts: ${stats.writesTried}`);
for (const x of notTested) console.log(`NOT TESTED ${x}`);
for (const x of findings) console.log(`LEAK ${x}`);
if (findings.length || notTested.length || !stats.readMeaningful) { console.error(`failed: ${findings.length} leak(s), ${notTested.length} not tested`); process.exit(1); }
console.log("Tenant isolation test passed.");
