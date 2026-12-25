import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FAMILY_CLASSES } from "../../lib/status";
import { Badge, type BadgeTone } from "./status-tag";

describe("Badge", () => {
  it("setiap nada memakai kelas tag dari keluarga status (rencana 2.3), bawaan netral", () => {
    const expected: Record<BadgeTone, string> = {
      slate: FAMILY_CLASSES.neutral.tag,
      green: FAMILY_CLASSES.success.tag,
      red: FAMILY_CLASSES.danger.tag,
      amber: FAMILY_CLASSES.warning.tag,
      blue: FAMILY_CLASSES.info.tag,
    };
    for (const [tone, classes] of Object.entries(expected) as [BadgeTone, string][]) {
      expect(renderToStaticMarkup(<Badge tone={tone}>Label</Badge>), tone).toContain(classes);
    }
    expect(renderToStaticMarkup(<Badge>Bawaan</Badge>)).toContain(FAMILY_CLASSES.neutral.tag);
  });

  it("nada purple dan brand sudah dihapus (7b Finalize): TypeScript menolak keduanya", () => {
    // @ts-expect-error purple bukan nada lagi (ungu tidak pernah status)
    const purple: BadgeTone = "purple";
    // @ts-expect-error brand bukan nada lagi (biru hanya untuk aksi dan info)
    const brand: BadgeTone = "brand";
    expect([purple, brand]).toHaveLength(2);
  });
});
