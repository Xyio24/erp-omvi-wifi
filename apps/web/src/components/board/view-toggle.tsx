/**
 * Pilihan tampilan Papan / Daftar untuk halaman Lead, Work Order, dan Tiket. Tombol dengan aria-pressed di dalam
 * grup "Tampilan" (SegmentedControl kit), bukan tablist: isi halaman tidak berganti panel, filter tetap sama.
 * Bawaan: papan di layar lebar, daftar di bawah 768px (lajur 288px tidak muat di HP).
 */
import { Kanban, List } from "lucide-react";
import { BELOW_MD_QUERY, useMediaQuery } from "../../lib/use-media-query";
import { SegmentedControl } from "../ui";

/** Nilai URL tetap "table" untuk daftar supaya tautan lama (?view=table) tetap berlaku. */
export type ListView = "board" | "table";

/** Tampilan efektif: pilihan di URL, atau bawaan per lebar layar. */
export function useListView(view: ListView | undefined): ListView {
  const narrow = useMediaQuery(BELOW_MD_QUERY);
  return view ?? (narrow ? "table" : "board");
}

export function ViewToggle({ value, onChange }: { value: ListView; onChange: (view: ListView) => void }) {
  return (
    <SegmentedControl
      label="Tampilan"
      size="sm"
      value={value}
      onChange={onChange}
      options={[
        // Kanban = lajur per status; List = baris berurutan. Ikon membantu mengenali dua tampilan yang sama-sama berisi data
        { value: "board", label: (<><Kanban className="size-4" aria-hidden /> Papan</>) },
        { value: "table", label: (<><List className="size-4" aria-hidden /> Daftar</>) },
      ]}
    />
  );
}
