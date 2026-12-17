/** Tab "Jaringan" di profil pelanggan: grafik NOC (status ONU, redaman, traffic, traffic live) per layanan. */
import { useState } from "react";
import { EmptyState, Select } from "../../components/ui";
import type { CustomerProfile } from "../../lib/types";
import { CustomerAlarmsSection } from "../alarms/customer-alarms";
import { SubscriptionNocPanel } from "../noc-charts";

export function NetworkTab({ data }: { data: CustomerProfile }) {
  const subs = data.subscriptions.filter((s) => s.status !== "pending_install");
  const main = subs.find((s) => s.isMain) ?? subs[0];
  const [selected, setSelected] = useState<string | null>(null);
  const current = subs.find((s) => s.id === selected) ?? main;
  if (!current) {
    return (
      <EmptyState title="Belum ada layanan terpasang">Grafik jaringan tersedia setelah layanan dipasang dan terhubung ke poller NOC.</EmptyState>
    );
  }
  return (
    <div className="min-w-0 space-y-4">
      {subs.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="net-sub" className="text-sm font-medium text-ink">
            Layanan
          </label>
          <Select id="net-sub" className="w-full sm:w-72" value={current.id} onChange={(e) => setSelected(e.target.value)}>
            {subs.map((s) => (
              <option key={s.id} value={s.id}>
                {s.pppoeUsername} · {s.package?.name ?? "tanpa paket"}
              </option>
            ))}
          </Select>
        </div>
      )}
      <CustomerAlarmsSection subscriptionId={current.id} />
      <SubscriptionNocPanel key={current.id} subscriptionId={current.id} />
    </div>
  );
}
