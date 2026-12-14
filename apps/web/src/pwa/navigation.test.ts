import { describe, expect, it } from "vitest";
import { mapsNavigationUrl, navigationTarget, telUrl, whatsappUrl } from "./navigation";

const home = { lat: -6.1712, lng: 106.8213 };
const planned = { lat: -6.1755, lng: 106.8271 };

describe("navigasi lapangan", () => {
  it("memprioritaskan lokasi pelanggan, lalu lokasi rencana WO", () => {
    expect(navigationTarget({ type: "gangguan", payload: {}, customer: { location: home } })).toEqual(home);
    expect(navigationTarget({ type: "build_rk", payload: { plannedLocation: planned }, customer: null })).toEqual(planned);
    expect(navigationTarget({ type: "open_area", payload: { location: planned }, customer: null })).toEqual(planned);
    expect(navigationTarget({ type: "psb", payload: {}, customer: { location: null } })).toBeNull();
  });

  it("pindah alamat menuju lokasi baru, bukan rumah lama", () => {
    expect(navigationTarget({ type: "relocate", payload: { newLocation: planned }, customer: { location: home } })).toEqual(planned);
  });

  it("mengabaikan titik yang rusak", () => {
    expect(navigationTarget({ type: "build_odp", payload: { plannedLocation: { lat: "x", lng: 1 } }, customer: null })).toBeNull();
  });

  it("URL navigasi memuat tujuan", () => {
    expect(mapsNavigationUrl(home)).toBe("https://www.google.com/maps/dir/?api=1&destination=-6.1712000,106.8213000&travelmode=driving");
  });

  it("tel & WhatsApp dari nomor lokal; nomor tidak valid -> null", () => {
    expect(telUrl("081200000001")).toBe("tel:+6281200000001");
    expect(whatsappUrl("6281200000001")).toBe("https://wa.me/6281200000001");
    expect(telUrl(null)).toBeNull();
    expect(whatsappUrl("123")).toBeNull();
  });
});
