import { describe, expect, it } from "vitest";
import { acsNbiUrlIssue } from "../src/acs";
import { deviceHostIssue } from "../src/device-host";

describe("deviceHostIssue (anti-SSRF alamat perangkat)", () => {
  it("menolak link-local, metadata cloud, unspecified, multicast", () => {
    for (const h of ["169.254.169.254", "169.254.0.1", "0.0.0.0", "0.1.2.3", "224.0.0.1", "255.255.255.255", "fe80::1", "febf::1", "ff02::1", "::", "[fe80::1]", "::ffff:169.254.169.254", "metadata.google.internal", "METADATA.GOOGLE.INTERNAL.", "instance-data"]) {
      expect(deviceHostIssue(h), h).not.toBeNull();
    }
  });

  it("mengizinkan alamat perangkat LAN, loopback (simulator), dan nama host biasa", () => {
    for (const h of ["10.0.0.25", "192.168.1.1", "172.16.0.9", "192.0.2.10", "127.0.0.1", "::1", "olt-utama", "router1.kantor.lan", "8.8.8.8"]) {
      expect(deviceHostIssue(h), h).toBeNull();
    }
  });
});

describe("acsNbiUrlIssue menolak alamat link-local", () => {
  it("169.254.x.x dan nama metadata ditolak, alamat lokal biasa diterima", () => {
    expect(acsNbiUrlIssue("http://169.254.169.254")).not.toBeNull();
    expect(acsNbiUrlIssue("http://metadata.google.internal")).not.toBeNull();
    expect(acsNbiUrlIssue("http://[fe80::1]:7557")).not.toBeNull();
    expect(acsNbiUrlIssue("http://genieacs-nbi:7557")).toBeNull();
    expect(acsNbiUrlIssue("http://192.0.2.5:7557")).toBeNull();
    expect(acsNbiUrlIssue("http://127.0.0.1:7557")).toBeNull();
  });
});
