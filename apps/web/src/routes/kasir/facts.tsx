/** Rail fakta layanan di halaman kasir (modul terpisah supaya bisa diuji tanpa memuat kerangka aplikasi). */
import { formatRupiah } from "@omvi/core";
import { StatusGlyph, type Fact } from "../../components/ui";
import type { CashierSubscription } from "../../lib/types";
import { formatDate, formatDateTime } from "../../lib/utils";
import { DueDate, SubscriptionStatusBadge } from "../customers/shared";

/** Fakta layanan untuk rail kiri. Isolir tampil sebagai tanggal biasa (bukan merah): isolir bukan gangguan (Q2). */
export function subscriptionFacts(sub: CashierSubscription, today: string): Fact[] {
  const facts: Fact[] = [
    { label: "Status", value: <SubscriptionStatusBadge status={sub.status} isFasum={sub.isFasum} /> },
    { label: "PPPoE", value: sub.pppoeUsername, mono: true },
    { label: "Paket", value: sub.package ? `${sub.package.name}, ${formatRupiah(sub.package.price)}` : null },
    { label: "Jatuh tempo", value: <DueDate date={sub.nextDueDate} state={sub.dueState} today={today} /> },
  ];
  if (sub.dueState === "overdue" && sub.daysOverdue !== null) {
    facts.push({
      label: "Terlambat",
      value: (
        <span className="inline-flex items-center gap-1.5 font-medium text-danger">
          <StatusGlyph shape="square" /> {sub.daysOverdue === 0 ? "jatuh tempo hari ini" : `${sub.daysOverdue} hari`}
        </span>
      ),
    });
  }
  if (sub.isolated) facts.push({ label: "Isolir sejak", value: formatDate(sub.isolatedSince) });
  facts.push({
    label: "Bayar terakhir",
    value: sub.lastPayment ? (
      <span>
        {formatDateTime(sub.lastPayment.paidAt)}
        <span className="block font-mono text-xs text-ink-muted">{sub.lastPayment.code}</span>
      </span>
    ) : null,
  });
  return facts;
}
