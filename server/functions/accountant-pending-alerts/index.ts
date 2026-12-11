import { serve } from "../_runtime/serve.ts";
import { corsHeaders } from '../_runtime/cors.ts';
import { requireUser } from '../_shared/auth.ts';
import { hasValidCronSecret } from '../_shared/cronSecret.ts';
import { env } from '../_runtime/env.ts';
import { createClient } from '@matbex/client';
import { sendTemplateEmail } from '../_shared/transactional-email-templates/send-email.ts';
import { pendingExpenseReasons, inventoryNeedsAttention, pendingSignature, type PendingRecord } from './pending.ts';
type Client = ReturnType<typeof createClient>;
interface Target { restaurantId: string; tenantId: string; name: string; recipient: string }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers:{...corsHeaders, 'Content-Type':'application/json'}});

// Restaurants that switched pending-work emails on (accountant_alert_settings, set through
// PUT /api/v1/accounting-alerts/settings), with their recipient.
async function targets(client: Client, restaurantId?: string): Promise<Target[]> {
  let q = client.from('accountant_alert_settings').select('restaurant_id,tenant_id,recipient_email,restaurants(name)').eq('enabled',true).not('recipient_email','is',null);
  if (restaurantId) q = q.eq('restaurant_id',restaurantId);
  const {data,error} = await q;
  if (error) throw error;
  return ((data || []) as Array<{restaurant_id: string; tenant_id: string; recipient_email: string; restaurants: {name: string | null} | null}>)
    .map(r => ({restaurantId:r.restaurant_id, tenantId:r.tenant_id, recipient:r.recipient_email, name:r.restaurants?.name || 'Matbex'}));
}

// One restaurant's open accounting work, emailed to its recipient unless nothing changed.
async function check(client: Client, {restaurantId, tenantId, name, recipient}: Target): Promise<{status: string; expenses?: number; inventory?: number}> {
  const load = async (table: 'expenses' | 'inventory_items', columns: string) => {
    const rows: PendingRecord[] = [];
    for (let offset=0; ;offset+=1000) {
      let q = client.from(table).select(columns).eq('restaurant_id',restaurantId).order('id').range(offset,offset+999);
      if (table==='expenses') q=q.eq('tenant_id',tenantId).is('deleted_at',null);
      else q=q.eq('is_active',true);
      const {data,error}=await q;
      if(error) throw error;
      rows.push(...(data || []) as unknown as PendingRecord[]);
      if(!data || data.length<1000) return rows;
    }
  };
  const [expenses,inventory] = await Promise.all([
    load('expenses','id,description,amount,vat_amount,branch_id,account_id,ledger_posted,approval_status,vat_split_status,deleted_at'),
    load('inventory_items','id,name,is_active,current_stock,reorder_level,branch_id'),
  ]);
  const pending=expenses.filter(r=>pendingExpenseReasons(r).length);
  const low=inventory.filter(inventoryNeedsAttention);
  // Sales missing from the ledger: closed days not posted, and days with POS sales but no End of Day.
  const [{data: unposted, error: uErr}, {data: noEod, error: nErr}] = await Promise.all([
    client.from('daily_sales_summary').select('sales_date,total_sales').eq('restaurant_id',restaurantId)
      .in('status',['closed','approved']).or('ledger_posted.is.null,ledger_posted.eq.false'),
    client.rpc('days_without_end_of_day',{p_restaurant_id:restaurantId,p_branch_id:null}),
  ]);
  if(uErr) throw uErr;
  if(nErr) throw nErr;
  const sum=(rows: Array<Record<string, unknown>>, k: string)=>rows.reduce((s,r)=>s+Number(r[k]||0),0);
  const sar=(n: number)=>n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' SAR';
  const u=(unposted||[]) as Array<Record<string, unknown>>, n=(noEod||[]) as Array<Record<string, unknown>>;
  const salesMissing=[
    ...(u.length?[`${u.length} closed day(s) not posted · ${sar(sum(u,'total_sales'))} (Daily Profit → Auto-post)`]:[]),
    ...(n.length?[`${n.length} day(s) with sales but no End of Day · ${sar(sum(n,'pos_total'))} (Sales → Day-End)`]:[]),
  ];
  // Month-end: card money not yet matched to a payout (1015), and whether last month is locked.
  const now=new Date();
  const lastMonthEnd=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),0)).toISOString().slice(0,10);
  const lastMonthLabel=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1)).toLocaleString('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
  const [{data: cardAcct}, {data: lock, error: lErr}] = await Promise.all([
    client.from('chart_of_accounts').select('id').eq('tenant_id',tenantId).eq('account_code','1015').maybeSingle(),
    client.from('fiscal_period_locks').select('period_end').eq('restaurant_id',restaurantId).eq('is_locked',true).order('period_end',{ascending:false}).limit(1),
  ]);
  if(lErr) throw lErr;
  let cardOutstanding=0;
  if(cardAcct?.id){
    for(let offset=0; ;offset+=1000){
      const {data,error}=await client.from('account_transactions').select('debit,credit').eq('tenant_id',tenantId).eq('account_id',cardAcct.id).or('is_voided.is.null,is_voided.eq.false').range(offset,offset+999);
      if(error) throw error;
      cardOutstanding+=(data||[]).reduce((s: number,r: Record<string, unknown>)=>s+Number(r.debit||0)-Number(r.credit||0),0);
      if(!data || data.length<1000) break;
    }
  }
  const lastLocked=(lock?.[0]?.period_end as string|undefined) ?? null;
  const {count: stockCounts, error: sErr}=await client.from('journal_entry_batches').select('id',{count:'exact',head:true})
    .eq('tenant_id',tenantId).like('reference_number',`STOCK-%-${lastMonthEnd.slice(0,7).replace('-','')}`);
  if(sErr) throw sErr;
  const lastMonthKey=lastMonthEnd.slice(0,7).replace('-','');
  const {count: overheadItems, error: oiErr}=await client.from('overhead_allocation').select('id',{count:'exact',head:true})
    .eq('restaurant_id',restaurantId).eq('is_active',true).gt('monthly_amount',0).lte('created_at',`${lastMonthEnd}T23:59:59`);
  if(oiErr) throw oiErr;
  const {count: overheadAccrued, error: oaErr}=await client.from('journal_entry_batches').select('id',{count:'exact',head:true})
    .eq('tenant_id',tenantId).like('reference_number',`OHACC-${lastMonthKey}%`);
  if(oaErr) throw oaErr;
  const {data: unpaidPayroll, error: pErr}=await client.from('payroll_records').select('amount')
    .eq('restaurant_id',restaurantId).eq('ledger_posted',false).lte('period_end',lastMonthEnd);
  if(pErr) throw pErr;
  const payrollTotal=(unpaidPayroll||[]).reduce((s: number,r: Record<string, unknown>)=>s+Number(r.amount||0),0);
  const monthEnd=[
    ...(overheadItems && !overheadAccrued?[`Rent and overheads not accrued for ${lastMonthLabel} (Accounting → Daily Overhead → Month-end overhead accrual)`]:[]),
    ...((unpaidPayroll||[]).length?[`${(unpaidPayroll||[]).length} salary record(s) not in the ledger · ${sar(payrollTotal)} (Staff → Payroll Journal)`]:[]),
    ...(cardOutstanding>0.005?[`Card sales waiting for the payout to be recorded · ${sar(cardOutstanding)} (Accounting → Card Settlement Clearing)`]:[]),
    ...(!stockCounts?[`No stock count posted for ${lastMonthLabel}: food cost not booked (COGS True-up → Month-end stock count)`]:[]),
    ...(!lastLocked || lastLocked<lastMonthEnd?[`${lastMonthLabel} is not locked${lastLocked?` (last locked to ${lastLocked})`:' (no month locked yet)'} (Accounting → Period Close)`]:[]),
  ];
  if(!pending.length && !low.length && !salesMissing.length && !monthEnd.length) return {status:'nothing_pending'};
  const signature=recipient+pendingSignature(expenses,inventory)+JSON.stringify(salesMissing)+JSON.stringify(monthEnd);
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature));
  const hash=Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,'0')).join('');
  const details=[...pending.slice(0,15).map(r=>`${r.description || 'Expense'} · ${pendingExpenseReasons(r).join(', ')}`),...low.slice(0,15).map(r=>`${r.name} · stock ${r.current_stock}, reorder level ${r.reorder_level}`)];
  const result=await sendTemplateEmail('accountant-pending-alert',recipient,{templateData:{restaurant:name,salesMissing,monthEnd,expenses:pending.length,vat:pending.filter(r=>r.vat_split_status==='pending').length,inventory:low.length,details},idempotencyKey:`accountant-pending-${restaurantId}-${hash}`});
  return result.sent ? {status:'sent',expenses:pending.length,inventory:low.length} : {status:'suppressed'};
}

serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', {headers:corsHeaders});
  if (req.method !== 'POST') return response({error:'Method not allowed'},405);
  try {
    // Two callers: the worker's daily schedule (x-cron-secret; server/src/jobs/schedules.ts),
    // which checks every restaurant that switched the emails on, and the accountant dashboard
    // (user JWT), which checks only the caller's own restaurant with the caller's access. The
    // recipient always comes from the restaurant's setting; the content-derived idempotency key
    // stops repeat sends of an unchanged backlog.
    if (await hasValidCronSecret(req)) {
      const client = createClient(env('API_URL')!, env('SERVICE_ROLE_KEY')!, {auth:{persistSession:false}});
      const results: Array<{restaurantId: string; status: string}> = [];
      for (const target of await targets(client)) {
        try { results.push({restaurantId:target.restaurantId, ...(await check(client,target))}); }
        catch (error) {
          console.error('Accounting alert failed', target.restaurantId, error instanceof Error ? error.message : 'Unknown error');
          results.push({restaurantId:target.restaurantId, status:'error'});
        }
      }
      return response({status:'ok', results});
    }
    const {userId, userClient} = await requireUser(req);
    const {data: profile, error: profileError} = await userClient.from('profiles').select('tenant_id,restaurant_id').eq('id',userId).single();
    if (profileError) throw profileError;
    if (!profile?.restaurant_id || !profile.tenant_id) return response({status:'not_enabled'});
    const [target] = await targets(userClient, profile.restaurant_id);
    if (!target || target.tenantId !== profile.tenant_id) return response({status:'not_enabled'});
    const permissions = await Promise.all(['accountant','owner','manager','superadmin'].map(role => userClient.rpc('has_role', {_user_id:userId,_role:role})));
    if (!permissions.some(p => !p.error && p.data === true)) return response({error:'Forbidden'},403);
    return response({...(await check(userClient,target)), recipient:target.recipient});
  } catch(error) {
    if(error instanceof Response) return response({error:'Unauthorized'},error.status);
    console.error('Accounting alert failed', error instanceof Error ? error.message : 'Unknown error');
    return response({error:'Accounting email could not be sent'},500);
  }
});
