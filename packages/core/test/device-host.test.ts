import { describe, expect, it } from "vitest";
import { acsNbiUrlIssue } from "../src/acs";
import { deviceHostIssue } from "../src/device-host";

describe("deviceHostIssue (anti-SSRF alamat perangkat)", () => {
  it("menolak link-local, metadata cloud, unspecified, multicast", () => {
    for (const h of ["169.254.169.254", "169.254.0.1", "0.0.0.0", "0.1.2.3", "224.0.0.1", "255.255.255.255", "fe80::1", "febf::1", "ff02::1", "::", "[fe80::1]", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "0000:0000:0000:0000:0000:ffff:a9fe:a9fe", "::FFFF:A9FE:A9FE", "::ffff:0:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "::a9fe:a9fe", "::ffff:0.0.0.1", "::ffff:e000:1", "fe80::1%eth0", "0:0:0:0:0:0:0:0", "metadata.google.internal", "METADATA.GOOGLE.INTERNAL.", "instance-data"]) {
      expect(deviceHostIssue(h), h).not.toBeNull();
    }
  });

  it("mengizinkan alamat perangkat LAN, loopback (simulator), dan nama host biasa", () => {
    for (const h of ["10.0.0.25", "192.168.1.1", "172.16.0.9", "192.0.2.10", "127.0.0.1", "::1", "0:0:0:0:0:0:0:1", "::ffff:c000:20a", "::ffff:192.0.2.10", "fd00::5", "2001:db8::1", "olt-utama", "router1.kantor.lan", "8.8.8.8"]) {
      expect(deviceHostIssue(h), h).toBeNull();
    }
  });
});

describe("deviceHostIssue IPv6 tidak valid", () => {
  it("menolak IPv6 yang tidak bisa diuraikan", () => {
    for (const h of ["1::2::3", ":::", "1:2:3:4:5:6:7", "g::1", "::ffff:1.2.3.999"]) expect(deviceHostIssue(h), h).not.toBeNull();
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
