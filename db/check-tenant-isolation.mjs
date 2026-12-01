/**
 * Tenant isolation test: can one business's owner reach another business's rows?
 *
 * For every public table that signed-in users or visitors have any rights on, this plants rows for
 * business B (by tenant_id/restaurant_id, or through a foreign key to B's parent row; platform tables
 * get a row that belongs to nobody) and then tries to read, update, delete and insert B's rows
 * as business A's owner (with MFA), accountant and cashier (restaurant role only), and as a
 * logged-out visitor. It acts the way PostgREST does: SET ROLE + request.jwt.claims. B's owner must
 * be able to read B's row wherever an attacker's result is to mean anything; tables even B's
 * owner cannot read are counted apart.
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

/** "table:operation" (anyone) or "table:operation:visitor" (logged out only) -> why. Keep it short and justified. */
const ALLOWED = {
  "client_errors:insert": "browser error reports, insert-only (also in check-rls.mjs)",
  "tenant_applications:insert": "public signup form, insert-only (also in check-rls.mjs)",
  "enquiry_form_events:insert": "website form analytics, insert-only",
  "newsletter_subscriptions:insert": "website newsletter form, insert-only",
  "page_views:insert": "website analytics, insert-only",
  "menu_item_branch_availability:read:visitor": "public storefront menu (also in check-rls.mjs)",
  "restaurant_branding:read:visitor": "public storefront branding (also in check-rls.mjs)",
  "platform_features:read": "feature catalogue for signed-in users",
  "standard_ingredient_categories:read": "reference list for signed-in users",
  "notification_preferences:insert-as-self": "own settings only; senders pick recipients from the business's own role holders",
  "push_subscriptions:insert-as-self": "own devices only; senders pick recipients from the business's own role holders",
  "chat_read_receipts:insert-as-self": "marks a message id read for yourself; the message itself stays unreadable",
  "announcement_dismissals:insert-as-self": "hides a platform announcement for yourself",
};
/** Matbex's own website and catalogue content: readable by everyone on purpose. */
for (const t of `addons cms_page_blocks cms_pages docs_step_versions docs_versions footer_link_settings landing_comparison_columns landing_comparison_rows landing_comparison_settings landing_faq landing_features landing_hero landing_mission landing_pricing_plans landing_sections landing_strings landing_testimonials landing_tools_categories landing_tools_items landing_tools_settings plans platform_currencies promotion_campaigns reserved_subdomains`.split(/\s+/)) ALLOWED[`${t}:read`] = "public Matbex content";

const sql = postgres(url, { max: 1, onnotice: () => {} });
const ROLLBACK = new Error("rollback");
const q = (n) => `"${n.replace(/"/g, '""')}"`;
const findings = [];
const notTested = [];
const stats = { tables: 0, readMeaningful: 0, readUnreadable: 0, reads: 0, writesTried: 0, rows: 0, direct: 0, child: 0, platform: 0 };
/** Columns naming a person. */
const PERSON = /(^|_)(user_id|profile_id|owner_id|member_id|created_by|requested_by|submitted_by|reported_by|sender_id|author_id|uploaded_by|invited_by|dismissed_by)$/;
/** Parents that do not say whose row a child is. */
const SHARED_PARENTS = new Set(["chart_of_accounts"]);
const STATUSES = ["active", "published", "approved", "open", "pending", "paid", "completed"];
const used = new Set();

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

    const found = await tx`
      select c.oid, c.relname as name,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) as tenant,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'restaurant_id' and not a.attisdropped) as restaurant,
             (select json_agg(json_build_object('col', a.attname, 'parent', pc.relname) order by a.attnum)
                from pg_constraint f join pg_class pc on pc.oid = f.confrelid and pc.relnamespace = 'public'::regnamespace
                join pg_attribute a on a.attrelid = c.oid and a.attnum = f.conkey[1]
               where f.conrelid = c.oid and f.contype = 'f' and cardinality(f.conkey) = 1 and pc.oid <> c.oid) as fks
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition order by 2`;
    // Parents before children, so a child can point at B's row in its parent.
    const tables = found.filter((t) => t.tenant || t.restaurant || t.name === "tenants").map((t) => ({ ...t, scoped: true }));
    const isScoped = new Set(tables.map((t) => t.name));
    let rest = found.filter((t) => !isScoped.has(t.name));
    for (let grew = true; grew;) {
      const next = rest.filter((t) => t.fks?.some((f) => isScoped.has(f.parent) && !SHARED_PARENTS.has(f.parent)));
      grew = next.length > 0;
      for (const t of next) { tables.push({ ...t, via: t.fks.find((f) => isScoped.has(f.parent) && !SHARED_PARENTS.has(f.parent)) }); isScoped.add(t.name); }
      rest = rest.filter((t) => !isScoped.has(t.name));
    }
    for (const t of rest) tables.push({ ...t, platform: true });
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
    const member = async (label, role, tenantWide) => {
      const u = { label, user: randomUUID(), pg: "authenticated" };
      await tx`insert into auth.users (id, email) values (${u.user}, ${`${u.user}@isolation.test`})`;
      await tx`insert into public.profiles (id, tenant_id, restaurant_id) values (${u.user}, ${A.tenant}, ${A.restaurant})
               on conflict (id) do update set tenant_id = excluded.tenant_id, restaurant_id = excluded.restaurant_id`;
      await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.user}, ${A.restaurant}, ${role})`;
      if (tenantWide) await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${u.user}, ${A.tenant}, ${role})`;
      return u;
    };
    A.label = "owner"; A.pg = B.pg = "authenticated";
    const attackers = [A, await member("accountant", "accountant", true), await member("cashier", "cashier", false), { label: "visitor", user: null, pg: "anon" }];

    /** Runs `fn` as that person, always undoing it. Returns {value} or {error}. */
    const asOwner = async (who, fn) => {
      let out;
      await tx.savepoint(async (sp) => {
        await sp`select set_config('request.jwt.claims', ${JSON.stringify(who.user ? { sub: who.user, role: who.pg, aal: "aal2" } : { role: who.pg })}, true),
                        set_config('request.jwt.claim.sub', ${who.user ?? ""}, true)`;
        await sp.unsafe(`set local role ${who.pg}`);
        out = { value: await fn(sp) };
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) out = { error: e }; });
      return out;
    };

    // The harness itself must work: each owner is who the database thinks they are.
    for (const [me, other] of [[A, B], [B, { ...A, label: "A" }]]) {
      const r = await asOwner(me, (sp) => sp`
        select auth.uid() = ${me.user}::uuid as uid, public.user_belongs_to_tenant(auth.uid(), ${me.tenant}::uuid) as mine,
               public.user_belongs_to_tenant(auth.uid(), ${other.tenant}::uuid) as theirs, public.is_superadmin(auth.uid()) as super`);
      const v = r.value?.[0];
      if (!v?.uid || !v.mine || v.theirs || v.super) throw new Error(`harness broken for ${me.tenant === A.tenant ? "A" : "B"}: ${r.error?.message ?? JSON.stringify(v)}`);
    }

    let n = 0;
    const parentId = new Map([["tenants", B.tenant], ["restaurants", B.restaurant], ["branches", B.branch]]);
    for (const t of tables) {
      const grantsOf = async (role) => new Set((await tx`
        select p from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
         where has_table_privilege(${role}, ${t.oid}::oid, p) or (p <> 'DELETE' and has_any_column_privilege(${role}, ${t.oid}::oid, p))`).map((r) => r.p));
      const grantsBy = { authenticated: await grantsOf("authenticated"), anon: await grantsOf("anon") };
      if (!grantsBy.authenticated.size && !grantsBy.anon.size) continue;
      stats.tables++;
      const cols = await tx`
        select a.attname as name, format_type(a.atttypid, null) as type, a.attgenerated <> '' as generated, a.attidentity <> '' as identity,
               coalesce(a.attnum = any(i.indkey), false) as pk, ty.typtype::text as typtype,
               (select e.enumlabel from pg_enum e where e.enumtypid = a.atttypid order by e.enumsortorder limit 1) as enum,
               (select array_agg(e.enumlabel::text) from pg_enum e where e.enumtypid = a.atttypid) as labels
          from pg_attribute a join pg_type ty on ty.oid = a.atttypid left join pg_index i on i.indrelid = a.attrelid and i.indisprimary
         where a.attrelid = ${t.oid} and a.attnum > 0 and not a.attisdropped`;
      const row = (b) => {
        const v = {};
        for (const c of cols) {
          if (c.generated) continue;
          if (c.name === "tenant_id") v[c.name] = b.tenant;
          else if (c.name === "restaurant_id") v[c.name] = b.restaurant;
          else if (t.via && c.name === t.via.col) v[c.name] = scope[1];
          else if (c.name === "branch_id" && c.type === "uuid") v[c.name] = b.branch;
          else if (c.pk) v[c.name] = c.enum ?? valueFor(c, ++n);
        }
        return v;
      };
      const insertSql = (v) => {
        const k = Object.keys(v);
        if (!k.length) return [`insert into public.${q(t.name)} default values`, []];
        return [`insert into public.${q(t.name)} (${k.map(q).join(",")}) overriding system value values (${k.map((_, i) => `$${i + 1}`).join(",")})`, k.map((x) => v[x])];
      };
      if (t.via && !parentId.has(t.via.parent)) { notTested.push(`${t.name}: no row of ${t.via.parent} to attach to`); continue; }
      const scope = t.name === "tenants" ? ["id", B.tenant] : t.tenant ? ["tenant_id", B.tenant] : t.restaurant ? ["restaurant_id", B.restaurant]
        : t.via ? [t.via.col, parentId.get(t.via.parent)] : [null, "1"];
      const where = scope[0] ? `${q(scope[0])}::text = $1` : "$1 = '1'";
      stats[t.platform ? "platform" : t.via ? "child" : "direct"]++;

      // Policies often depend on the row ("is_active = true"): plant B's rows plain, with every flag
      // on, with every flag off, and with each common status, so conditional policies are tried too.
      const flags = (on) => Object.fromEntries(cols.filter((c) => c.type === "boolean" && !c.generated).map((c) => [c.name, on]));
      const variants = [{}, flags(true), flags(false)];
      const status = cols.find((c) => c.name === "status" && !c.generated);
      for (const v of STATUSES) {
        if (status && (status.labels ? status.labels.includes(v) : /text|character/.test(status.type))) variants.push({ ...flags(true), status: v });
      }
      let planted = 0;
      let why = null;
      for (const v of variants) {
        const r = { ...row(B), ...v };
        await tx.savepoint(async (sp) => { const [s, p] = insertSql(r); await sp.unsafe(s, p); }).then(() => {
          planted++;
          if (r.id && !parentId.has(t.name)) parentId.set(t.name, r.id);
        }, (e) => { why = e; });
      }
      if (!planted) {
        const [{ c }] = await tx.unsafe(`select count(*)::int as c from public.${q(t.name)} where ${where}`, [scope[1]]);
        if (!c) { notTested.push(`${t.name}: could not plant a row (${why.message})`); continue; }
      }
      stats.rows += planted;
      const denied = (e) => e.code === "42501";
      const seen = new Map();
      const add = (op, who) => seen.set(op, [...(seen.get(op) ?? []), who.label]);
      const unclear = (op, who, e) => notTested.push(`${t.name}:${op} as ${who.label} (${e.message})`);
      const read = (who) => asOwner(who, async (sp) => (await sp.unsafe(`select 1 from public.${q(t.name)} where ${where} limit 1`, [scope[1]])).length);
      if (grantsBy.authenticated.has("SELECT")) {
        const b = await read(B);
        if (b.value) stats.readMeaningful++; // the positive control
        else { stats.readUnreadable++; if (verbose) console.log(`unreadable even to its own owner: ${t.name}${b.error ? ` (${b.error.message})` : ""}`); }
      }
      const setCol = cols.find((c) => !c.generated && !c.identity && !c.pk && !["tenant_id", "restaurant_id", "branch_id"].includes(c.name)) ?? cols.find((c) => c.name === scope[0]);
      for (const who of attackers) {
        const grants = grantsBy[who.pg];
        if (grants.has("SELECT")) {
          stats.reads++;
          const r = await read(who);
          if (r.error && !denied(r.error)) unclear("read", who, r.error);
          else if (r.value) add("read", who);
        }
        // Writes name B's rows, as a browser would (id=eq...). Triggers are off, so this is RLS alone.
        for (const [op, priv, stmt] of [
          ["update", "UPDATE", `update public.${q(t.name)} set ${q(setCol.name)} = ${q(setCol.name)} where ${where}`],
          ["delete", "DELETE", `delete from public.${q(t.name)} where ${where}`],
        ]) {
          if (!grants.has(priv)) continue;
          stats.writesTried++;
          const r = await asOwner(who, async (sp) => (await sp.unsafe(stmt, [scope[1]])).count);
          if (r.error && !denied(r.error)) unclear(op, who, r.error);
          else if (r.value) add(op, who);
        }
        if (grants.has("INSERT")) {
          // Plain; then claiming the row ("user_id = auth.uid()" is how people grant themselves
          // things): every uuid that names a person is the attacker, once per role where there is one.
          const people = who.user ? Object.fromEntries(cols.filter((c) => c.type === "uuid" && !c.generated && PERSON.test(c.name)).map((c) => [c.name, who.user])) : {};
          const role = cols.find((c) => c.name === "role" && c.labels);
          const tries = [{}, ...(Object.keys(people).length ? (role ? role.labels.map((l) => ({ ...people, role: l })) : [people]) : [])];
          let got = null;
          let odd = null;
          for (const v of tries) {
            stats.writesTried++;
            const [s, p] = insertSql({ ...row(B), ...v });
            const r = await asOwner(who, async (sp) => { await sp.unsafe(s, p); return 1; });
            if (r.value) got = v;
            else if (!denied(r.error)) odd = r.error;
          }
          if (got) add(Object.keys(got).length ? "insert-as-self" : "insert", who);
          else if (odd) unclear("insert", who, odd);
        }
      }
      for (const [op, whos] of seen) {
        const key = `${t.name}:${op}`;
        const plain = `${t.name}:insert`; // claiming the row adds nothing where anyone may insert
        if (op === "insert-as-self" && ALLOWED[plain]) { used.add(plain); continue; }
        const left = ALLOWED[key] ? [] : whos.filter((w) => !(w === "visitor" && ALLOWED[`${key}:visitor`]));
        for (const k of [key, `${key}:visitor`]) if (ALLOWED[k]) used.add(k);
        if (left.length) findings.push(`${key} by ${t.platform ? "a" : "another business's"} ${left.join(", ")}`);
      }
    }
    throw ROLLBACK;
  });
} catch (e) {
  if (e !== ROLLBACK) { console.error("tenant isolation test could not run:", e.message); await sql.end(); process.exit(1); }
}
await sql.end();

console.log(`tables: ${stats.tables} (${stats.direct} direct, ${stats.child} child, ${stats.platform} platform); rows planted: ${stats.rows}; tables where B's owner reads B's row (so A seeing nothing means something): ${stats.readMeaningful}; unreadable to both: ${stats.readUnreadable}; read attempts: ${stats.reads}; write attempts: ${stats.writesTried}`);
for (const k of Object.keys(ALLOWED)) if (!used.has(k)) console.warn(`allow-list entry no longer needed: ${k}`);
for (const x of notTested) console.log(`NOT TESTED ${x}`);
for (const x of findings) console.log(`LEAK ${x}`);
if (findings.length || notTested.length || !stats.readMeaningful) { console.error(`failed: ${findings.length} leak(s), ${notTested.length} not tested`); process.exit(1); }
console.log("Tenant isolation test passed.");
