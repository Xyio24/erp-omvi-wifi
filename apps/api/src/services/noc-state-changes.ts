/**
 * Perubahan status ONU terbaru (semua layanan). Poller menulis satu sampel per layanan per menit, jadi
 * jendela 24 jam bisa jutaan baris. Pencarian dimulai dari jendela pendek lalu melebar sampai `limit`
 * perubahan terkumpul. Jendela antara hanya menerima perubahan yang lebih baru dari awal jendela + MARGIN
 * (sampel pertama per layanan di jendela belum punya pembanding); jendela terakhir (sebesar `hours`) diberi satu
 * sampel pembanding tepat sebelum awal jendela per layanan (lewat indeks), jadi hasilnya sama persis dengan
 * membandingkan seluruh jendela. Satu-satunya selisih: layanan yang sampelnya terputus lebih lama dari MARGIN
 * tepat di awal jendela antara bisa kehilangan satu perubahan pada sampel pertama setelah putus.
 */
import { sql } from "@omvi/db";
import { db } from "../db";
import { createTtlCache } from "../lib/ttl-cache";

export type StateChangeRow = {
  time: string;
  subscription_id: string;
  state: string;
  prev_state: string;
  customer_id: string;
  customer_code: string;
  customer_name: string;
};

const MIN_MS = 60_000;
/** Batas aman sampel pertama jendela (interval poller status ONU bawaan 60 detik). */
const MARGIN_MS = 5 * MIN_MS;

/** Lebar jendela pencarian (menit), naik bertahap dan berakhir di `hours` jam. */
export function stateChangeWindows(hours: number): number[] {
  const total = hours * 60;
  const steps = [10, 60, 360, 1440].filter((m) => m < total);
  return [...steps, total];
}

async function queryWindow(since: Date, limit: number, exact: boolean): Promise<StateChangeRow[]> {
  const seed = exact
    ? sql`union all
      select p.time, p.subscription_id, p.state
      from subscriptions s0
      cross join lateral (
        select st.time, st.subscription_id, st.state
        from onu_state_samples st
        where st.subscription_id = s0.id and st.time < ${since}
        order by st.time desc
        limit 1
      ) p`
    : sql``;
  const accept = new Date(since.getTime() + (exact ? 0 : MARGIN_MS));
  const { rows } = await db.execute<StateChangeRow>(sql`
    with win as (
      select time, subscription_id, state from onu_state_samples where time >= ${since}
      ${seed}
    )
    select x.time, x.subscription_id, x.state, x.prev_state, c.id as customer_id, c.code as customer_code, c.name as customer_name
    from (
      select time, subscription_id, state, lag(state) over (partition by subscription_id order by time) as prev_state
      from win
    ) x
    join subscriptions s on s.id = x.subscription_id
    join customers c on c.id = s.customer_id
    where x.time >= ${accept} and x.prev_state is not null and x.prev_state <> x.state
    order by x.time desc
    limit ${limit}`);
  return rows;
}

/** Hasil dipakai ulang sebentar: poller menulis status tiap menit, sedangkan halaman NOC dibuka banyak orang. */
const stateChangeCache = createTtlCache<StateChangeRow[]>(process.env.VITEST ? 0 : 15_000);

export function clearStateChangeCache(): void {
  stateChangeCache.clear();
}

export function findStateChanges(options: { hours: number; limit: number; now?: number }): Promise<StateChangeRow[]> {
  // Panggilan dengan `now` eksplisit (tes, pembacaan historis) tidak di-cache
  if (options.now !== undefined) return searchStateChanges(options);
  return stateChangeCache.get(`${options.hours}:${options.limit}`, () => searchStateChanges(options));
}

async function searchStateChanges(options: { hours: number; limit: number; now?: number }): Promise<StateChangeRow[]> {
  const now = options.now ?? Date.now();
  const windows = stateChangeWindows(options.hours);
  let rows: StateChangeRow[] = [];
  for (const [i, minutes] of windows.entries()) {
    rows = await queryWindow(new Date(now - minutes * MIN_MS), options.limit, i === windows.length - 1);
    if (rows.length >= options.limit) break;
  }
  return rows;
}
