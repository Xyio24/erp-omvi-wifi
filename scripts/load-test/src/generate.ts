/**
 * Pembangkit data sintetis untuk uji beban. Semua data fiktif dan DETERMINISTIK: ID, nama, nominal, dan waktu
 * diturunkan dari hash (benih + jenis + nomor baris), jadi benih & jangkar waktu yang sama menghasilkan
 * isi basis data yang sama persis (id pun sama). Pembangkitan memakai SQL set-based (generate_series) supaya
 * 10.000 pelanggan + jutaan sampel time-series selesai dalam hitungan menit.
 *
 * Pengaman: nama database dinilai assertLoadDatabase (@omvi/core): "omvi" & "omvi_test" TIDAK PERNAH boleh; hanya
 * database berakhiran _load (atau --allow-db=<nama persis>). Ditambah pemeriksaan isi: bila ada pelanggan, area,
 * atau OLT yang BUKAN buatan generator ini, generator menolak (database itu berisi data sungguhan).
 */
import { assertLoadDatabase, type LoadGuardOptions } from "@omvi/core";
import type { Pool, PoolClient } from "pg";
import { DENSE_WINDOW_MIN, estimateSampleRows, type LoadPlan } from "./plan";

/** Awalan penanda data sintetis (kode pelanggan LT000001, area LT001, OLT LT-OLT-1). */
export const SYNTHETIC_CUSTOMER_PREFIX = "LT";

export interface GenerateOptions {
  reset?: boolean;
  guard?: LoadGuardOptions;
  log?: (line: string) => void;
}

export interface GenerateResult {
  database: string;
  seconds: number;
  rows: Record<string, number>;
}

/** Tabel yang diisi generator, dalam urutan pelaporan. */
export const GENERATED_TABLES = [
  "olts",
  "pon_ports",
  "areas",
  "rks",
  "rk_ports",
  "odps",
  "odp_ports",
  "staff",
  "onu_devices",
  "power_readings",
  "customers",
  "subscriptions",
  "payments",
  "cash_transactions",
  "work_orders",
  "work_order_events",
  "tickets",
  "ticket_events",
  "alarms",
  "inbox_conversations",
  "inbox_messages",
  "onu_state_samples",
  "onu_optical",
  "traffic_samples",
] as const;

const HELPERS = `
create or replace function pg_temp.h(tag text, i bigint) returns bigint language sql stable as
$$ select ('x' || substr(md5(current_setting('omvi.load_seed') || ':' || tag || ':' || i::text), 1, 15))::bit(60)::bigint $$;
-- UUID v4 yang sah (versi 4, varian 8): validasi uuid ketat di API menolak UUID acak biasa
create or replace function pg_temp.v4(m text) returns uuid language sql immutable as
$$ select (substr(m, 1, 12) || '4' || substr(m, 14, 3) || '8' || substr(m, 18))::uuid $$;
create or replace function pg_temp.u(tag text, i bigint) returns uuid language sql stable as
$$ select pg_temp.v4(md5(current_setting('omvi.load_seed') || '#' || tag || '#' || i::text)) $$;
create or replace function pg_temp.us(tag text, k text) returns uuid language sql stable as
$$ select pg_temp.v4(md5(current_setting('omvi.load_seed') || '#' || tag || '#' || k)) $$;
create or replace function pg_temp.anchor() returns timestamptz language sql stable as
$$ select current_setting('omvi.load_anchor')::timestamptz $$;
create or replace function pg_temp.today() returns date language sql stable as
$$ select (pg_temp.anchor() at time zone 'Asia/Jakarta')::date $$;
create or replace function pg_temp.rk_code(a bigint, r int) returns text language sql stable as
$$ select 'LT' || lpad((a + 1)::text, 3, '0') || ' 1.' || (1 + a / 16) || '.' || (1 + a % 16) || '.' || r $$;
`;

/** Titik di sekitar Monas Jakarta: pusat area bergeser kecil per area, pelanggan menyebar di dalamnya. */
const LAT = (a: string, jitterTag: string, i: string) =>
  `(-6.17 - ((${a}) % 10) * 0.004 - (pg_temp.h('${jitterTag}', ${i}) % 2000) / 1000000.0)`;
const LNG = (a: string, jitterTag: string, i: string) =>
  `(106.82 + ((${a}) / 10 % 10) * 0.004 + (pg_temp.h('${jitterTag}x', ${i}) % 2000) / 1000000.0)`;
const POINT = (a: string, tag: string, i: string) => `ST_SetSRID(ST_MakePoint(${LNG(a, tag, i)}, ${LAT(a, tag, i)}), 4326)`;

interface Step {
  name: string;
  sql: string;
}

function steps(plan: LoadPlan): Step[] {
  const N = plan.customers;
  const A = plan.areas;
  const PA = plan.perArea;
  const T = plan.technicians;
  // Indeks pelanggan -> area / ODP / port ODP (100 pelanggan per area, 8 port per ODP, 16 ODP per area)
  const area = "(c.i / " + PA + ")";
  const slot = "(c.i % " + PA + ")";
  const odpIdx = `(${area} * 16 + ${slot} / 8)`;
  const odpPortIdx = `(${odpIdx} * 8 + ${slot} % 8)`;

  return [
    {
      name: "topologi (OLT, PON, area, RK, ODP)",
      sql: `
insert into olts (id, name, vendor, model, mgmt_host, cli_protocol, live_mode, notes)
values (pg_temp.u('olt', 0), 'LT-OLT-1', 'ZTE', 'C320', '192.0.2.1', 'telnet', false, 'Data sintetis uji beban');
insert into pon_ports (id, olt_id, shelf, slot, port, code)
select pg_temp.u('pon', a), pg_temp.u('olt', 0), 1, 1 + a / 16, 1 + a % 16, '1.' || (1 + a / 16) || '.' || (1 + a % 16)
from generate_series(0, ${A - 1}) a;
insert into areas (id, name, short_code, pon_port_id, notes)
select pg_temp.u('area', a), 'Area Contoh LT' || lpad((a + 1)::text, 3, '0'), 'LT' || lpad((a + 1)::text, 3, '0'), pg_temp.u('pon', a), 'Data sintetis uji beban'
from generate_series(0, ${A - 1}) a;
insert into rks (id, area_id, rk_no, code, status, location)
select pg_temp.u('rk', a * 2 + r - 1), pg_temp.u('area', a), r, pg_temp.rk_code(a, r), 'active', ${POINT("a", "rk", "(a * 2 + r)")}
from generate_series(0, ${A - 1}) a, generate_series(1, 2) r;
insert into rk_ports (id, rk_id, port_no)
select pg_temp.u('rkp', (a * 2 + r - 1) * 8 + p - 1), pg_temp.u('rk', a * 2 + r - 1), p
from generate_series(0, ${A - 1}) a, generate_series(1, 2) r, generate_series(1, 8) p;
insert into odps (id, rk_port_id, code, status, location)
select pg_temp.u('odp', a * 16 + o), pg_temp.u('rkp', (a * 2 + o / 8) * 8 + o % 8),
  pg_temp.rk_code(a, 1 + o / 8) || '.' || (1 + o % 8), 'active', ${POINT("a", "odp", "(a * 16 + o)")}
from generate_series(0, ${A - 1}) a, generate_series(0, 15) o;
insert into odp_ports (id, odp_id, port_no)
select pg_temp.u('odpp', (a * 16 + o) * 8 + p - 1), pg_temp.u('odp', a * 16 + o), p
from generate_series(0, ${A - 1}) a, generate_series(0, 15) o, generate_series(1, 8) p;`,
    },
    {
      name: "pegawai teknisi",
      sql: `
insert into staff (id, name, phone, active)
select pg_temp.u('staff', t), 'Teknisi Contoh ' || (t + 1), '0812-0000-' || lpad((9000 + t)::text, 4, '0'), true
from generate_series(0, ${T - 1}) t;
insert into staff_roles (staff_id, role) select pg_temp.u('staff', t), 'teknisi' from generate_series(0, ${T - 1}) t;`,
    },
    {
      name: "pelanggan",
      sql: `
insert into customers (id, code, name, phone, address, location, closing_by_label, created_at, updated_at)
select pg_temp.u('cust', c.i), 'LT' || lpad((c.i + 1)::text, 6, '0'), 'Pelanggan Contoh ' || (c.i + 1),
  '0812-0000-' || lpad((c.i % 10000)::text, 4, '0'), 'Jl. Contoh No. ' || (c.i + 1) || ', Jakarta Pusat',
  ${POINT(area, "cust", "c.i")}, 'Admin',
  pg_temp.anchor() - ((400 + pg_temp.h('cdate', c.i) % 300) || ' days')::interval,
  pg_temp.anchor() - ((400 + pg_temp.h('cdate', c.i) % 300) || ' days')::interval
from generate_series(0, ${N - 1}) c(i);`,
    },
    {
      name: "ONU dan layanan",
      sql: `
create temp table lt_sub as
select c.i,
  case
    when pg_temp.h('stat', c.i) % 1000 < 880 then 'active'
    when pg_temp.h('stat', c.i) % 1000 < 940 then 'isolated'
    when pg_temp.h('stat', c.i) % 1000 < 970 then 'terminated'
    when pg_temp.h('stat', c.i) % 1000 < 985 then 'suspended'
    else 'pending_install'
  end as status,
  case when pg_temp.h('fasum', c.i) % 500 = 0 then true else false end as is_fasum
from generate_series(0, ${N - 1}) c(i);
insert into onu_devices (id, asset_code, model_id, gpon_sn, status, received_at, issued_at)
select pg_temp.u('onu', c.i), 'LT-' || lpad((c.i + 1)::text, 6, '0'),
  (select id from ont_models where prefix = (array['F609V3', 'F670L', 'F672Y'])[1 + (pg_temp.h('model', c.i) % 3)::int]),
  'ZTEG' || lpad((c.i + 1)::text, 8, '0'), 'installed', pg_temp.today() - 300, pg_temp.today() - 290
from lt_sub c where c.status in ('active', 'isolated', 'suspended');
insert into subscriptions (id, customer_id, package_id, status, is_fasum, odp_port_id, pon_port_id, onu_index, onu_device_id,
  pppoe_username, psb_date, activated_at, next_due_date, isolated_since, terminated_at, termination_reason, created_at, updated_at)
select pg_temp.u('sub', c.i), pg_temp.u('cust', c.i),
  (select id from packages order by name offset (pg_temp.h('pkg', c.i) % 5)::int limit 1),
  c.status::subscription_status, c.is_fasum,
  case when c.status = 'terminated' then null else pg_temp.u('odpp', ${odpPortIdx}) end,
  case when c.status = 'terminated' then null else pg_temp.u('pon', ${area}) end,
  case when c.status in ('active', 'isolated', 'suspended') then (c.i % ${PA}) + 1 end,
  case when c.status in ('active', 'isolated', 'suspended') then pg_temp.u('onu', c.i) end,
  'lt' || lpad((c.i + 1)::text, 6, '0'),
  case when c.status <> 'pending_install' then pg_temp.today() - (400 + (pg_temp.h('cdate', c.i) % 300))::int end,
  case when c.status <> 'pending_install' then pg_temp.anchor() - ((400 + pg_temp.h('cdate', c.i) % 300) || ' days')::interval end,
  case c.status
    when 'active' then pg_temp.today() + ((pg_temp.h('due', c.i) % 41) - 12)::int
    when 'isolated' then pg_temp.today() - (31 + pg_temp.h('due', c.i) % 60)::int
    when 'suspended' then pg_temp.today() - (5 + pg_temp.h('due', c.i) % 30)::int
  end,
  case when c.status = 'isolated' then pg_temp.today() - (30 + pg_temp.h('due', c.i) % 60)::int end,
  case when c.status = 'terminated' then pg_temp.anchor() - ((pg_temp.h('term', c.i) % 300) || ' days')::interval end,
  case when c.status = 'terminated' then 'Pindah (data sintetis)' end,
  pg_temp.anchor() - ((400 + pg_temp.h('cdate', c.i) % 300) || ' days')::interval,
  pg_temp.anchor() - ((pg_temp.h('upd', c.i) % 30) || ' days')::interval
from lt_sub c;
-- Redaman ONU saat instalasi (baseline untuk daftar "ONU bermasalah")
insert into power_readings (node_type, node_id, kind, value_dbm, source, measured_at)
select 'subscription', pg_temp.u('sub', c.i), 'onu_rx', (-(19 + (pg_temp.h('rx', c.i) % 80) / 10.0))::real, 'install',
  pg_temp.anchor() - ((390 + pg_temp.h('cdate', c.i) % 300) || ' days')::interval
from lt_sub c where c.status in ('active', 'isolated', 'suspended');
drop table lt_sub;`,
    },
    {
      name: "pembayaran dan buku kas",
      sql: `
insert into payments (id, code, customer_id, subscription_id, amount, method, cash_account_id, paid_at, periods, source,
  period_start, period_end, previous_due_date, cashier_label, created_at, updated_at)
select pg_temp.us('pay', s.pppoe_username || ':' || k.k), 'KW-LT-' || lpad(((substr(s.pppoe_username, 3)::int - 1) * ${plan.paymentMonths} + k.k + 1)::text, 8, '0'),
  s.customer_id, s.id, pk.price,
  case when pg_temp.h('pm', substr(s.pppoe_username, 3)::int * 100 + k.k) % 2 = 0 then 'cash' else 'transfer' end,
  (select id from cash_accounts order by name offset (pg_temp.h('pm', substr(s.pppoe_username, 3)::int * 100 + k.k) % 2)::int limit 1),
  ((s.next_due_date - 30 * k.k - 30)::timestamp + interval '1 day' + (pg_temp.h('pt', substr(s.pppoe_username, 3)::int * 100 + k.k) % 36000) * interval '1 second') at time zone 'Asia/Jakarta',
  1, 'cashier', s.next_due_date - 30 * k.k - 30, s.next_due_date - 30 * k.k, s.next_due_date - 30 * k.k - 30, 'Kasir Contoh',
  ((s.next_due_date - 30 * k.k - 30)::timestamp + interval '1 day') at time zone 'Asia/Jakarta',
  ((s.next_due_date - 30 * k.k - 30)::timestamp + interval '1 day') at time zone 'Asia/Jakarta'
from subscriptions s
join packages pk on pk.id = s.package_id
cross join generate_series(0, ${plan.paymentMonths - 1}) k(k)
where s.pppoe_username ~ '^lt[0-9]{6}$' and s.status in ('active', 'isolated', 'suspended') and not s.is_fasum;
insert into cash_transactions (id, account_id, direction, amount, tx_date, category_id, description, ref_type, ref_id, customer_id)
select pg_temp.us('cashpay', p.code), p.cash_account_id, 'in', p.amount, (p.paid_at at time zone 'Asia/Jakarta')::date,
  (select id from cash_categories where system_key = 'customer_payment'), 'Pembayaran ' || p.code, 'payment', p.id, p.customer_id
from payments p where p.code like 'KW-LT-%';
insert into cash_transactions (id, account_id, direction, amount, tx_date, category_id, description)
select pg_temp.u('cashexp', m * 40 + x), (select id from cash_accounts order by name offset (x % 2) limit 1), 'out',
  (50 + pg_temp.h('exp', m * 40 + x) % 1950) * 1000, pg_temp.today() - (m * 30 + x % 28),
  (select id from cash_categories where system_key = 'operational'), 'Biaya operasional contoh ' || (m * 40 + x + 1)
from generate_series(0, ${plan.paymentMonths - 1}) m, generate_series(0, 39) x;`,
    },
    {
      name: "work order",
      sql: `
insert into work_orders (id, code, type, status, priority, title, area_id, odp_id, customer_id, subscription_id, scheduled_date,
  submission, submitted_at, closed_at, created_at, updated_at)
select pg_temp.u('wo', w.i), 'WO-LT-' || lpad((w.i + 1)::text, 7, '0'), w.type::wo_type, w.status::wo_status,
  (array['low', 'normal', 'normal', 'high'])[1 + (pg_temp.h('prio', w.i) % 4)::int],
  case w.type when 'psb' then 'PSB contoh ' else 'Gangguan contoh ' end || (w.i + 1),
  pg_temp.u('area', w.c / ${PA}), pg_temp.u('odp', (w.c / ${PA}) * 16 + (w.c % ${PA}) / 8), pg_temp.u('cust', w.c), pg_temp.u('sub', w.c),
  pg_temp.today() - w.age,
  case when w.status in ('submitted', 'validated', 'closed') then '{"catatan": "Data sintetis"}'::jsonb end,
  case when w.status in ('submitted', 'validated', 'closed') then pg_temp.anchor() - (w.age || ' days')::interval end,
  case when w.status = 'closed' then pg_temp.anchor() - (w.age || ' days')::interval end,
  pg_temp.anchor() - ((w.age + 1) || ' days')::interval, pg_temp.anchor() - (w.age || ' days')::interval
from (
  select i, 'psb' as type, (i * 2) % ${N} as c, 'closed' as status, (pg_temp.h('age', i) % 360)::int as age
  from generate_series(0, ${plan.psbWorkOrders - 1}) i
  union all
  select ${plan.psbWorkOrders} + i, 'gangguan', (pg_temp.h('fc', i) % ${N})::int,
    case
      when pg_temp.h('fs', i) % 100 < 60 then 'closed'
      when pg_temp.h('fs', i) % 100 < 70 then 'in_progress'
      when pg_temp.h('fs', i) % 100 < 80 then 'assigned'
      when pg_temp.h('fs', i) % 100 < 90 then 'submitted'
      when pg_temp.h('fs', i) % 100 < 95 then 'draft'
      else 'cancelled'
    end,
    (pg_temp.h('age', ${plan.psbWorkOrders} + i) % 120)::int
  from generate_series(0, ${plan.faultWorkOrders - 1}) i
) w;
insert into work_order_assignees (work_order_id, staff_id, is_lead)
select wo.id, pg_temp.u('staff', pg_temp.h('tech', substr(wo.code, 7)::int) % ${T}), true
from work_orders wo where wo.code like 'WO-LT-%' and wo.status <> 'draft';
insert into work_order_events (work_order_id, from_status, to_status, note, at)
select wo.id, null, 'draft', 'Dibuat (data sintetis)', wo.created_at from work_orders wo where wo.code like 'WO-LT-%';
insert into work_order_events (work_order_id, from_status, to_status, note, at)
select wo.id, 'draft', wo.status, 'Status akhir (data sintetis)', wo.updated_at from work_orders wo where wo.code like 'WO-LT-%' and wo.status <> 'draft';`,
    },
    {
      name: "tiket",
      sql: `
insert into tickets (id, code, customer_id, subscription_id, channel, category, priority, status, subject, description,
  sla_started_at, sla_due_at, first_response_at, resolved_at, closed_at, created_at, updated_at)
select pg_temp.u('tkt', t.i), 'TKT-LT-' || lpad((t.i + 1)::text, 6, '0'), pg_temp.u('cust', t.c), pg_temp.u('sub', t.c),
  (array['whatsapp', 'telepon', 'datang', 'sistem', 'portal'])[1 + (pg_temp.h('ch', t.i) % 5)::int]::ticket_channel,
  (array['internet_mati', 'lambat', 'putus_putus', 'ganti_password_wifi', 'tagihan', 'lainnya'])[1 + (pg_temp.h('cat', t.i) % 6)::int]::ticket_category,
  (array['low', 'normal', 'normal', 'high', 'urgent'])[1 + (pg_temp.h('tp', t.i) % 5)::int]::ticket_priority,
  t.status::ticket_status, 'Keluhan contoh ' || (t.i + 1), 'Data sintetis uji beban',
  t.created, t.created + interval '24 hours',
  case when t.status <> 'open' then t.created + interval '30 minutes' end,
  case when t.status in ('resolved', 'closed') then t.created + interval '5 hours' end,
  case when t.status = 'closed' then t.created + interval '6 hours' end,
  t.created, t.created + interval '6 hours'
from (
  select i, (pg_temp.h('tc', i) % ${N})::int as c,
    case
      when pg_temp.h('ts', i) % 100 < 15 then 'open'
      when pg_temp.h('ts', i) % 100 < 30 then 'in_progress'
      when pg_temp.h('ts', i) % 100 < 35 then 'waiting_customer'
      when pg_temp.h('ts', i) % 100 < 50 then 'resolved'
      when pg_temp.h('ts', i) % 100 < 95 then 'closed'
      else 'cancelled'
    end as status,
    pg_temp.anchor() - ((pg_temp.h('tt', i) % (120 * 86400)) || ' seconds')::interval as created
  from generate_series(0, ${plan.tickets - 1}) i
) t;
insert into ticket_events (ticket_id, kind, visibility, body, to_status, at)
select tk.id, 'created', 'internal', 'Tiket dibuat (data sintetis)', 'open', tk.created_at from tickets tk where tk.code like 'TKT-LT-%';
insert into ticket_events (ticket_id, kind, visibility, body, at)
select tk.id, 'comment', 'internal', 'Catatan contoh', tk.created_at + interval '20 minutes' from tickets tk where tk.code like 'TKT-LT-%' and tk.status <> 'open';`,
    },
    {
      name: "alarm",
      sql: `
insert into alarms (id, scope_type, scope_id, type, severity, title, affected_count, started_at, created_at, updated_at)
select pg_temp.u('alm', k), 'subscription', pg_temp.u('sub', k * ${Math.max(1, Math.floor(N / plan.openAlarms))}),
  (array['offline', 'los', 'low_rx', 'dying_gasp'])[1 + (k % 4)], (array['minor', 'major', 'critical'])[1 + (k % 3)],
  'Alarm contoh ' || (k + 1), 1, pg_temp.anchor() - ((pg_temp.h('as', k) % 86400) || ' seconds')::interval,
  pg_temp.anchor() - ((pg_temp.h('as', k) % 86400) || ' seconds')::interval, pg_temp.anchor()
from generate_series(0, ${plan.openAlarms - 1}) k;
insert into alarms (id, scope_type, scope_id, type, severity, title, affected_count, started_at, cleared_at, created_at, updated_at)
select pg_temp.u('almh', k), 'subscription', pg_temp.u('sub', (pg_temp.h('hc', k) % ${N})::int),
  (array['offline', 'los', 'low_rx', 'dying_gasp'])[1 + (pg_temp.h('ht', k) % 4)::int], 'minor',
  'Alarm riwayat contoh ' || (k + 1), 1, s.t, s.t + ((10 + pg_temp.h('hd', k) % 600) || ' minutes')::interval, s.t, s.t
from generate_series(0, ${plan.clearedAlarms - 1}) k
cross join lateral (select pg_temp.anchor() - ((86400 + pg_temp.h('hs', k) % (29 * 86400)) || ' seconds')::interval as t) s;`,
    },
    {
      name: "kotak masuk WhatsApp",
      sql: `
insert into inbox_conversations (id, msisdn, display_name, customer_id, match_state, status, last_message_at, created_at, updated_at)
select pg_temp.u('conv', k), '62812000' || lpad(k::text, 5, '0'), 'Kontak Contoh ' || (k + 1), pg_temp.u('cust', k * ${Math.max(1, Math.floor(N / plan.conversations))}),
  'single', case when pg_temp.h('cs', k) % 10 < 7 then 'open' else 'done' end,
  pg_temp.anchor() - ((pg_temp.h('cl', k) % (60 * 86400)) || ' seconds')::interval,
  pg_temp.anchor() - ((60 * 86400) || ' seconds')::interval, pg_temp.anchor()
from generate_series(0, ${plan.conversations - 1}) k;
insert into inbox_messages (id, conversation_id, waha_id, body, sent_at, received_at, read_at, created_at)
select pg_temp.u('msg', k * ${plan.messagesPerConversation} + m), c.id, 'LT-' || k || '-' || m, 'Pesan contoh ' || (m + 1) || ' (data sintetis)',
  c.last_message_at - ((${plan.messagesPerConversation} - m) * interval '7 minutes'), c.last_message_at - ((${plan.messagesPerConversation} - m) * interval '7 minutes'),
  case when pg_temp.h('rd', k * 10 + m) % 5 <> 0 then c.last_message_at else null end,
  c.last_message_at - ((${plan.messagesPerConversation} - m) * interval '7 minutes')
from generate_series(0, ${plan.conversations - 1}) k
join inbox_conversations c on c.id = pg_temp.u('conv', k)
cross join generate_series(0, ${plan.messagesPerConversation - 1}) m;`,
    },
    {
      name: "sampel time-series (status, redaman, traffic)",
      // Diurutkan menurut waktu (seperti poller yang menulis tiap siklus): urutan fisik heap sama dengan produksi,
      // sehingga pemindaian indeks waktu berjalan berurutan, bukan acak
      sql: `
create temp table lt_mon as
select s.id, substr(s.pppoe_username, 3)::int as i, s.status::text as status
from subscriptions s where s.onu_device_id is not null and s.pppoe_username ~ '^lt[0-9]{6}$';
create temp table lt_ticks as
select t as time, true as dense from generate_series(pg_temp.anchor() - interval '${DENSE_WINDOW_MIN} minutes', pg_temp.anchor(), interval '1 minute') t
union all
select t, false from generate_series(pg_temp.anchor() - interval '${plan.sampleDays} days', pg_temp.anchor() - interval '${DENSE_WINDOW_MIN} minutes' - interval '1 second', make_interval(mins => ${plan.sampleIntervalMin})) t;
insert into onu_state_samples (time, subscription_id, state)
select k.time, m.id,
  case
    when m.status <> 'active' then 'offline'
    when pg_temp.h('flaky', m.i) % 100 = 0 and k.time > pg_temp.anchor() - interval '2 hours' then 'los'
    when pg_temp.h('st' || m.i, extract(epoch from k.time)::bigint) % 500 = 0 then 'dying_gasp'
    else 'working'
  end
from lt_ticks k cross join lt_mon m order by k.time;
insert into onu_optical (time, subscription_id, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm, temperature_c, voltage_v)
select k.time, m.id, -(18 + (pg_temp.h('rx' || m.i, extract(epoch from k.time)::bigint) % 800) / 100.0)::real,
  (2 + (pg_temp.h('tx', m.i) % 200) / 100.0)::real, -(20 + (pg_temp.h('ox', m.i) % 500) / 100.0)::real,
  (38 + (pg_temp.h('tc', m.i) % 100) / 10.0)::real, 3.3::real
from lt_ticks k cross join lt_mon m where m.status = 'active' and (not k.dense or extract(minute from k.time)::int % 5 = 0) order by k.time;
insert into traffic_samples (time, subscription_id, rx_bps, tx_bps, online, ip_address)
select k.time, m.id, (1000000 + pg_temp.h('rb' || m.i, extract(epoch from k.time)::bigint) % 80000000),
  (500000 + pg_temp.h('tb' || m.i, extract(epoch from k.time)::bigint) % 20000000), m.status = 'active',
  '192.0.2.' || (1 + m.i % 254)
from lt_ticks k cross join lt_mon m where not k.dense or extract(minute from k.time)::int % 5 = 0 order by k.time;
drop table lt_mon;
drop table lt_ticks;`,
    },
  ];
}

/** Hitung baris tabel-tabel hasil generator (untuk laporan). */
async function countRows(client: PoolClient): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of GENERATED_TABLES) {
    const r = await client.query<{ n: string }>(`select count(*)::text as n from "${t}"`);
    out[t] = Number(r.rows[0]!.n);
  }
  return out;
}

/** Isi database dengan data sintetis sesuai rencana. */
export async function generate(pool: Pool, databaseUrl: string, plan: LoadPlan, options: GenerateOptions = {}): Promise<GenerateResult> {
  const database = assertLoadDatabase(databaseUrl, options.guard);
  const log = options.log ?? (() => {});
  const started = Date.now();
  const client = await pool.connect();
  try {
    // Pastikan klien benar-benar tersambung ke database yang dinilai (bukan sekadar URL-nya)
    const cur = await client.query<{ db: string }>("select current_database() as db");
    if (cur.rows[0]!.db !== database) throw new Error(`Generator data uji beban menolak berjalan: tersambung ke "${cur.rows[0]!.db}", bukan "${database}"`);

    const foreign = await client.query<{ what: string; n: string }>(`
      select 'pelanggan' as what, count(*)::text as n from customers where code not like 'LT%'
      union all select 'area', count(*)::text from areas where short_code not like 'LT%'
      union all select 'OLT', count(*)::text from olts where name not like 'LT-%'`);
    for (const r of foreign.rows) {
      if (Number(r.n) > 0) throw new Error(`Generator data uji beban menolak berjalan: database berisi ${r.n} ${r.what} yang bukan buatan generator (data sungguhan?)`);
    }
    const existing = await client.query<{ n: string }>("select count(*)::text as n from customers");
    if (Number(existing.rows[0]!.n) > 0) {
      if (!options.reset) throw new Error("Database sudah berisi data sintetis; ulangi dengan --reset untuk menghapusnya dan membangkitkan ulang");
      log("reset: menghapus data sintetis lama...");
      await client.query(`truncate customers, areas, olts, onu_devices, power_readings, work_orders, tickets, alarms, cash_transactions,
        inbox_conversations, onu_state_samples, onu_optical, traffic_samples restart identity cascade`);
      // Pegawai asli (mis. akun owner untuk login uji) tidak disentuh: hanya teknisi buatan generator
      await client.query("delete from staff where name like 'Teknisi Contoh %'");
    }
    const refs = await client.query<{ pk: string; om: string; ca: string; cc: string }>(`
      select (select count(*) from packages)::text as pk, (select count(*) from ont_models where prefix in ('F609V3', 'F670L', 'F672Y'))::text as om,
        (select count(*) from cash_accounts)::text as ca, (select count(*) from cash_categories where system_key in ('customer_payment', 'operational'))::text as cc`);
    const ref = refs.rows[0]!;
    if (Number(ref.pk) < 5 || Number(ref.om) < 3 || Number(ref.ca) < 2 || Number(ref.cc) < 2) {
      throw new Error("Data referensi (paket, model ONT, akun kas) belum ada: jalankan seed dulu (corepack pnpm db:seed)");
    }

    log(`rencana: ${plan.customers} pelanggan, ${plan.areas} area, ±${estimateSampleRows(plan).toLocaleString("id-ID")} sampel per tabel time-series`);
    await client.query("select set_config('omvi.load_seed', $1, false), set_config('omvi.load_anchor', $2, false)", [plan.seed, plan.anchor]);
    await client.query(HELPERS);
    for (const step of steps(plan)) {
      const t0 = Date.now();
      await client.query("begin");
      try {
        await client.query(step.sql);
        await client.query("commit");
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw new Error(`Langkah "${step.name}" gagal: ${(e as Error).message}`);
      }
      log(`${step.name}: selesai (${((Date.now() - t0) / 1000).toFixed(1)} dtk)`);
    }
    log("memperbarui agregat traffic per jam dan statistik planner...");
    await client.query("call refresh_continuous_aggregate('traffic_hourly', null, null)");
    await client.query("analyze");
    const rows = await countRows(client);
    return { database, seconds: (Date.now() - started) / 1000, rows };
  } finally {
    client.release();
  }
}

/**
 * Tambahkan sampel "segar" (15 menit terakhir sampai sekarang, kerapatan poller sebenarnya) untuk semua ONU.
 * Generator mengacu pada jangkar waktu saat dimulai; pembangkitan berjam-jam membuat ringkasan NOC (yang hanya
 * melihat sampel beberapa menit terakhir) kosong. Dipanggil sebelum mengukur supaya NOC dan mesin alarm
 * bekerja pada data realistis. Hanya menambah baris baru (tidak mengubah yang ada); database dinilai pengaman yang sama.
 */
export async function refreshFreshSamples(pool: Pool, databaseUrl: string, plan: LoadPlan, options: GenerateOptions = {}): Promise<number> {
  const database = assertLoadDatabase(databaseUrl, options.guard);
  const client = await pool.connect();
  try {
    const cur = await client.query<{ db: string }>("select current_database() as db");
    if (cur.rows[0]!.db !== database) throw new Error(`Generator data uji beban menolak berjalan: tersambung ke "${cur.rows[0]!.db}", bukan "${database}"`);
    const now = new Date();
    now.setUTCSeconds(0, 0);
    await client.query("select set_config('omvi.load_seed', $1, false), set_config('omvi.load_anchor', $2, false)", [plan.seed, now.toISOString()]);
    await client.query(HELPERS);
    await client.query("begin");
    try {
      await client.query(`
create temp table lt_mon on commit drop as
select s.id, substr(s.pppoe_username, 3)::int as i, s.status::text as status
from subscriptions s where s.onu_device_id is not null and s.pppoe_username ~ '^lt[0-9]{6}$';
create temp table lt_ticks on commit drop as
select t as time from generate_series(pg_temp.anchor() - interval '15 minutes', pg_temp.anchor(), interval '1 minute') t;
insert into onu_state_samples (time, subscription_id, state)
select k.time, m.id,
  case when m.status <> 'active' then 'offline'
       when pg_temp.h('flaky', m.i) % 100 = 0 then 'los'
       else 'working' end
from lt_mon m cross join lt_ticks k on conflict do nothing;
insert into onu_optical (time, subscription_id, onu_rx_dbm, onu_tx_dbm, olt_rx_dbm, temperature_c, voltage_v)
select k.time, m.id, -(18 + (pg_temp.h('rx' || m.i, extract(epoch from k.time)::bigint) % 800) / 100.0)::real,
  (2 + (pg_temp.h('tx', m.i) % 200) / 100.0)::real, -(20 + (pg_temp.h('ox', m.i) % 500) / 100.0)::real,
  (38 + (pg_temp.h('tc', m.i) % 100) / 10.0)::real, 3.3::real
from lt_mon m cross join lt_ticks k where m.status = 'active' and extract(minute from k.time)::int % 5 = 0 on conflict do nothing;
insert into traffic_samples (time, subscription_id, rx_bps, tx_bps, online, ip_address)
select k.time, m.id, (1000000 + pg_temp.h('rb' || m.i, extract(epoch from k.time)::bigint) % 80000000),
  (500000 + pg_temp.h('tb' || m.i, extract(epoch from k.time)::bigint) % 20000000), m.status = 'active',
  '192.0.2.' || (1 + m.i % 254)
from lt_mon m cross join lt_ticks k where extract(minute from k.time)::int % 5 = 0 on conflict do nothing;`);
      await client.query("commit");
    } catch (e) {
      await client.query("rollback").catch(() => {});
      throw new Error(`Sampel segar gagal: ${(e as Error).message}`);
    }
    const r = await client.query<{ n: string }>("select count(*)::text as n from onu_state_samples where time >= $1", [new Date(now.getTime() - 16 * 60_000)]);
    return Number(r.rows[0]!.n);
  } finally {
    client.release();
  }
}
