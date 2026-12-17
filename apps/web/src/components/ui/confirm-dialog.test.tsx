import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmProvider, createDialogController, useConfirm, validatePromptValue, type DialogItem } from "./confirm-dialog";

function harness() {
  const shown: (DialogItem | null)[] = [];
  const controller = createDialogController((i) => shown.push(i));
  return { controller, shown, last: () => shown[shown.length - 1] };
}

describe("validatePromptValue", () => {
  it("isian wajib tidak boleh kosong atau hanya spasi", () => {
    expect(validatePromptValue("", true)).toBe("Wajib diisi.");
    expect(validatePromptValue("   \t", true)).toBe("Wajib diisi.");
    expect(validatePromptValue(" alasan ", true)).toBeNull();
  });
  it("isian tidak wajib boleh kosong", () => {
    expect(validatePromptValue("", false)).toBeNull();
    expect(validatePromptValue("", undefined)).toBeNull();
  });
});

describe("createDialogController", () => {
  it("confirm: setuju menghasilkan true, batal false", async () => {
    const h = harness();
    const p1 = h.controller.api.confirm({ title: "Hapus?" });
    const item1 = h.last()!;
    expect(item1.kind).toBe("confirm");
    h.controller.settle(item1, true);
    await expect(p1).resolves.toBe(true);
    expect(h.last()).toBeNull(); // kotak ditutup

    const p2 = h.controller.api.confirm({ title: "Hapus?", destructive: true });
    h.controller.settle(h.last()!, false);
    await expect(p2).resolves.toBe(false);
  });

  it("prompt: mengembalikan teks, atau null bila dibatalkan", async () => {
    const h = harness();
    const p1 = h.controller.api.prompt({ title: "Batalkan", label: "Alasan", required: true });
    h.controller.settle(h.last()!, "salah input");
    await expect(p1).resolves.toBe("salah input");

    const p2 = h.controller.api.prompt({ title: "Batalkan", label: "Alasan" });
    h.controller.settle(h.last()!, null);
    await expect(p2).resolves.toBeNull();
  });

  it("pemanggilan beruntun diantre: satu kotak per waktu, urut", async () => {
    const h = harness();
    const a = h.controller.api.confirm({ title: "A" });
    const b = h.controller.api.prompt({ title: "B", label: "x" });
    const c = h.controller.api.confirm({ title: "C" });
    expect(h.shown).toHaveLength(1); // hanya A yang tampil
    expect(h.last()!.opts.title).toBe("A");

    h.controller.settle(h.last()!, true);
    await expect(a).resolves.toBe(true);
    expect(h.last()!.opts.title).toBe("B");

    h.controller.settle(h.last()!, "isi");
    await expect(b).resolves.toBe("isi");
    expect(h.last()!.opts.title).toBe("C");

    h.controller.settle(h.last()!, false);
    await expect(c).resolves.toBe(false);
    expect(h.last()).toBeNull();
  });
});

describe("ConfirmProvider", () => {
  it("merender anak tanpa kotak terbuka", () => {
    const html = renderToString(
      <ConfirmProvider>
        <p>isi halaman</p>
      </ConfirmProvider>,
    );
    expect(html).toContain("isi halaman");
    expect(html).not.toContain("<dialog");
  });

  it("useConfirm di luar provider memberi galat yang jelas", () => {
    function Probe() {
      useConfirm();
      return null;
    }
    expect(() => renderToString(<Probe />)).toThrow(/ConfirmProvider/);
  });
});
