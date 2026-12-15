/**
 * Laporan Inventaris: nilai stok, mutasi per barang, ONT per model dan status, serta pemakaian material per WO.
 * Nilai stok = saldo x harga satuan penerimaan RAB terakhir (barang tanpa riwayat harga bernilai kosong).
 */
import { WO_TYPE_LABELS, type WoType } from "@omvi/core";
import { sql } from "@omvi/db";
import { TZ, col, num, rowsOf, sumBy, tsFrom, tsTo, type ReportCtx, type ReportModule, type TableBody } from "./shared";

const SIGNED = sql`(case m.type when 'out' then -m.qty else m.qty end)`;

async function stockValue(_ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ sku: string | null; name: string; category: string; unit: string; qty: number; unit_price: number | null }>(sql`
    select i.sku, i.name, i.category, i.unit, coalesce(b.qty, 0)::float8 as qty,
           (select l.unit_price from purchase_request_lines l join purchase_requests pr on pr.id = l.purchase_request_id
             where l.item_id = i.id and l.received_qty > 0 and l.unit_price > 0 and pr.status <> 'cancelled'
             order by coalesce(pr.received_at, pr.updated_at) desc, l.line_no desc limit 1) as unit_price
    from items i left join stock_balances b on b.item_id = i.id
    where i.active order by i.category, i.name`);
  const body = rows.map((r) => {
    const qty = num(r.qty);
    const price = r.unit_price === null ? null : num(r.unit_price);
    return { sku: r.sku, name: r.name, category: r.category, unit: r.unit, qty, unitPrice: price, value: price === null ? null : Math.round(Math.max(qty, 0) * price) };
  });
  const missing = body.filter((r) => r.unitPrice === null && r.qty > 0).length;
  return {
    columns: [col.text("sku", "SKU"), col.text("name", "Barang"), col.text("category", "Kategori"), col.text("unit", "Satuan"), col.dec("qty", "Stok"), col.money("unitPrice", "Harga satuan terakhir"), col.money("value", "Nilai stok")],
    rows: body,
    totals: { sku: "Total", name: null, category: null, unit: null, qty: null, unitPrice: null, value: sumBy(body, (r) => r.value ?? 0) },
    description: "Stok saat laporan dibuat dengan harga satuan dari penerimaan RAB terakhir.",
    note: missing > 0 ? `${missing} barang berstok belum punya riwayat harga pembelian sehingga tidak masuk nilai stok.` : null,
  };
}

async function movements(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ name: string; unit: string; category: string; opening: number; qin: number; qout: number; qreturn: number; adjust: number }>(sql`
    select i.name, i.unit, i.category,
           coalesce(sum(${SIGNED}) filter (where m.moved_at < ${tsFrom(ctx)}), 0)::float8 as opening,
           coalesce(sum(m.qty) filter (where m.type = 'in' and m.moved_at >= ${tsFrom(ctx)} and m.moved_at < ${tsTo(ctx)}), 0)::float8 as qin,
           coalesce(sum(m.qty) filter (where m.type = 'out' and m.moved_at >= ${tsFrom(ctx)} and m.moved_at < ${tsTo(ctx)}), 0)::float8 as qout,
           coalesce(sum(m.qty) filter (where m.type = 'return' and m.moved_at >= ${tsFrom(ctx)} and m.moved_at < ${tsTo(ctx)}), 0)::float8 as qreturn,
           coalesce(sum(m.qty) filter (where m.type = 'adjust' and m.moved_at >= ${tsFrom(ctx)} and m.moved_at < ${tsTo(ctx)}), 0)::float8 as adjust
    from items i join stock_movements m on m.item_id = i.id and m.moved_at < ${tsTo(ctx)}
    group by i.id, i.name, i.unit, i.category
    having count(*) filter (where m.moved_at >= ${tsFrom(ctx)}) > 0
    order by i.category, i.name`);
  const body = rows.map((r) => ({
    name: r.name,
    category: r.category,
    unit: r.unit,
    opening: num(r.opening),
    qin: num(r.qin),
    qout: num(r.qout),
    qreturn: num(r.qreturn),
    adjust: num(r.adjust),
    closing: num(r.opening) + num(r.qin) - num(r.qout) + num(r.qreturn) + num(r.adjust),
  }));
  return {
    columns: [col.text("name", "Barang"), col.text("category", "Kategori"), col.text("unit", "Satuan"), col.dec("opening", "Stok awal"), col.dec("qin", "Masuk"), col.dec("qout", "Keluar"), col.dec("qreturn", "Kembali"), col.dec("adjust", "Penyesuaian"), col.dec("closing", "Stok akhir")],
    rows: body,
    totals: null,
    description: "Hanya barang yang bergerak pada periode. Satuan berbeda antar barang sehingga tidak dijumlahkan.",
  };
}

async function onuByStatus(_ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ model: string; stock: number; installed: number; faulty: number; returned: number; lost: number; total: number }>(sql`
    select om.name as model,
           count(*) filter (where d.status = 'stock')::int as stock, count(*) filter (where d.status = 'installed')::int as installed,
           count(*) filter (where d.status = 'faulty')::int as faulty, count(*) filter (where d.status = 'returned')::int as returned,
           count(*) filter (where d.status = 'lost')::int as lost, count(d.id)::int as total
    from ont_models om left join onu_devices d on d.model_id = om.id
    group by om.id, om.name order by om.name`);
  const body = rows.map((r) => ({ model: r.model, stock: num(r.stock), installed: num(r.installed), faulty: num(r.faulty), returned: num(r.returned), lost: num(r.lost), total: num(r.total) }));
  const totals: Record<string, string | number> = { model: "Total" };
  for (const k of ["stock", "installed", "faulty", "returned", "lost", "total"] as const) totals[k] = sumBy(body, (r) => r[k]);
  return {
    columns: [col.text("model", "Model ONT"), col.int("stock", "Di gudang"), col.int("installed", "Terpasang"), col.int("faulty", "Rusak"), col.int("returned", "Dikembalikan"), col.int("lost", "Hilang"), col.int("total", "Total")],
    rows: body,
    totals,
    description: "Keadaan saat laporan dibuat.",
  };
}

const MATERIAL_WHERE = (ctx: ReportCtx) => sql`
  m.ref_type = 'work_order' and m.type in ('out', 'return') and m.moved_at >= ${tsFrom(ctx)} and m.moved_at < ${tsTo(ctx)}`;

async function materialsByType(ctx: ReportCtx): Promise<TableBody> {
  const rows = await rowsOf<{ type: string; item: string; unit: string; qout: number; qreturn: number }>(sql`
    select w.type::text as type, i.name as item, i.unit,
           coalesce(sum(m.qty) filter (where m.type = 'out'), 0)::float8 as qout, coalesce(sum(m.qty) filter (where m.type = 'return'), 0)::float8 as qreturn
    from stock_movements m join work_orders w on w.id = m.ref_id join items i on i.id = m.item_id
    where ${MATERIAL_WHERE(ctx)}
    group by w.type, i.id, i.name, i.unit order by w.type, i.name`);
  return {
    columns: [col.text("type", "Jenis WO"), col.text("item", "Material"), col.text("unit", "Satuan"), col.dec("qout", "Keluar"), col.dec("qreturn", "Dikembalikan"), col.dec("net", "Terpakai")],
    rows: rows.map((r) => ({ type: WO_TYPE_LABELS[r.type as WoType] ?? r.type, item: r.item, unit: r.unit, qout: num(r.qout), qreturn: num(r.qreturn), net: num(r.qout) - num(r.qreturn) })),
    totals: null,
    description: "Material yang dikeluarkan untuk work order pada periode, dikurangi yang dikembalikan.",
  };
}

async function materialsByWo(ctx: ReportCtx): Promise<TableBody> {
  const [list, count] = await Promise.all([
    rowsOf<{ code: string; type: string; status: string; customer: string | null; item: string; unit: string; qout: number; qreturn: number }>(sql`
      select w.code, w.type::text as type, w.status::text as status, c.code as customer, i.name as item, i.unit,
             coalesce(sum(m.qty) filter (where m.type = 'out'), 0)::float8 as qout, coalesce(sum(m.qty) filter (where m.type = 'return'), 0)::float8 as qreturn
      from stock_movements m join work_orders w on w.id = m.ref_id join items i on i.id = m.item_id left join customers c on c.id = w.customer_id
      where ${MATERIAL_WHERE(ctx)}
      group by w.id, w.code, w.type, w.status, c.code, i.id, i.name, i.unit
      order by w.code, i.name
      limit ${ctx.paging.limit} offset ${ctx.paging.offset}`),
    rowsOf<{ n: number }>(sql`
      select count(*)::int as n from (
        select 1 from stock_movements m where ${MATERIAL_WHERE(ctx)} group by m.ref_id, m.item_id
      ) x`),
  ]);
  return {
    columns: [col.text("code", "Kode WO"), col.text("type", "Jenis"), col.text("customer", "ID pelanggan"), col.text("item", "Material"), col.text("unit", "Satuan"), col.dec("qout", "Keluar"), col.dec("qreturn", "Dikembalikan"), col.dec("net", "Terpakai")],
    rows: list.map((r) => ({ code: r.code, type: WO_TYPE_LABELS[r.type as WoType] ?? r.type, customer: r.customer, item: r.item, unit: r.unit, qout: num(r.qout), qreturn: num(r.qreturn), net: num(r.qout) - num(r.qreturn) })),
    totals: null,
    total: num(count[0]?.n),
    description: `Per work order dan material, periode ${TZ}.`,
  };
}

async function summary(ctx: ReportCtx) {
  const [value, models, mv] = await Promise.all([stockValue(ctx), onuByStatus(ctx), movements(ctx)]);
  return [
    { key: "stockValue", label: "Nilai stok", type: "money" as const, section: "cash" as const, value: Number(value.totals?.value ?? 0) },
    { key: "movingItems", label: "Barang bergerak", type: "integer" as const, value: mv.rows.length },
    { key: "onuStock", label: "ONT di gudang", type: "integer" as const, value: Number(models.totals?.stock ?? 0) },
    { key: "onuFaulty", label: "ONT rusak", type: "integer" as const, value: Number(models.totals?.faulty ?? 0) },
  ];
}

export const inventoryReport: ReportModule = { tables: { stockValue, movements, onuByStatus, materialsByType, materialsByWo }, summary };
