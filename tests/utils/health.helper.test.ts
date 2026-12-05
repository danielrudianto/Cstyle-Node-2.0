import { runHealthChecks } from "../../src/utils/health.helper";

/*
  /health menentukan apakah deploy otomatis mempertahankan versi baru atau
  mengembalikannya. Yang dijaga: satu komponen yang mati, menggantung, atau
  melempar galat HARUS membuat hasilnya tidak sehat — dan pesan galatnya
  tidak boleh bocor ke jawaban, karena endpoint ini terbuka tanpa login.
*/
describe("runHealthChecks", () => {
  it("sehat bila semua pemeriksaan lolos", async () => {
    const hasil = await runHealthChecks({
      mongo: async () => true,
      redis: async () => true,
      worker: async () => true,
    });

    expect(hasil.ok).toBe(true);
    expect(hasil.checks).toEqual({ mongo: "ok", redis: "ok", worker: "ok" });
  });

  it("tidak sehat bila worker mati walau API dan database hidup", async () => {
    const hasil = await runHealthChecks({
      mongo: async () => true,
      worker: async () => false,
    });

    expect(hasil.ok).toBe(false);
    expect(hasil.checks.worker).toBe("fail");
  });

  it("galat dihitung gagal dan pesannya tidak ikut dikirim", async () => {
    const hasil = await runHealthChecks({
      mongo: async () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:27017 rahasia");
      },
    });

    expect(hasil.ok).toBe(false);
    expect(hasil.checks.mongo).toBe("fail");
    expect(JSON.stringify(hasil)).not.toContain("27017");
    expect(JSON.stringify(hasil)).not.toContain("rahasia");
  });

  it("pemeriksaan yang menggantung dihitung timeout, bukan ditunggu selamanya", async () => {
    const mulai = Date.now();
    const hasil = await runHealthChecks(
      { redis: () => new Promise<boolean>(() => {}) },
      50
    );

    expect(hasil.ok).toBe(false);
    expect(hasil.checks.redis).toBe("timeout");
    expect(Date.now() - mulai).toBeLessThan(1000);
  });

  it("hanya nilai true yang dianggap lolos", async () => {
    const hasil = await runHealthChecks({
      redis: async () => "PONG" as unknown as boolean,
    });

    expect(hasil.ok).toBe(false);
  });
});
