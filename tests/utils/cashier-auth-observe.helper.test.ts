import {
  CallerChecks,
  formatStoreUID,
  identifyCaller,
  observeCashierAuth,
} from "../../src/utils/cashier-auth-observe.helper";

/*
  Aturan pengamat endpoint kasir yang masih terbuka:
    1. Mode amati (bawaan): TIDAK ADA permintaan yang ditolak.
    2. Mode enforce: tanpa kredensial sah -> 401; token / kode toko sah -> lolos.
    3. Kode toko 32 karakter disusun jadi UUID sebelum dicocokkan.
    4. Log tanpa kredensial dibatasi per jam; ringkasan memuat hitungan tiap jenis.
    5. Database galat tidak memutus kasir di mode amati.
*/

const STORE_RAW = "0123456789abcdef0123456789abcdef";
const STORE_UUID = "01234567-89ab-cdef-0123-456789abcdef";

const checks: CallerChecks = {
  verifyToken: (t) => t === "valid",
  storeExists: async (uid) => uid === STORE_UUID,
};

const req = (headers: Record<string, string> = {}) =>
  ({ headers, socket: { remoteAddress: "10.0.0.9" } } as any);

const res = () => {
  const r: any = { code: 0, body: null };
  r.status = (c: number) => ((r.code = c), r);
  r.send = (b: any) => ((r.body = b), r);
  return r;
};

async function run(mw: any, headers: Record<string, string>) {
  const r = res();
  let passed = false;
  await mw(req(headers), r, () => (passed = true));
  return { passed, code: r.code };
}

describe("formatStoreUID", () => {
  it("menyusun 32 karakter jadi UUID", () => {
    expect(formatStoreUID(STORE_RAW)).toBe(STORE_UUID);
  });
});

describe("identifyCaller", () => {
  it("token sah -> token", async () => {
    expect(await identifyCaller(req({ authorization: "Bearer valid" }), checks)).toBe("token");
  });
  it("token rusak -> none, walau ada kode toko (sama dengan anyIntercept)", async () => {
    expect(
      await identifyCaller(req({ authorization: "Bearer jelek", store: STORE_RAW }), checks)
    ).toBe("none");
  });
  it("kode toko aktif -> store", async () => {
    expect(await identifyCaller(req({ store: STORE_RAW }), checks)).toBe("store");
  });
  it("kode toko asing -> none", async () => {
    expect(await identifyCaller(req({ store: "f".repeat(32) }), checks)).toBe("none");
  });
  it("tanpa header -> none", async () => {
    expect(await identifyCaller(req(), checks)).toBe("none");
  });
  it("database galat -> none, tidak melempar", async () => {
    const broken: CallerChecks = { ...checks, storeExists: async () => { throw new Error("db"); } };
    expect(await identifyCaller(req({ store: STORE_RAW }), broken)).toBe("none");
  });
});

describe("observeCashierAuth", () => {
  it("mode amati: tanpa kredensial tetap lolos, tapi dicatat dengan IP", async () => {
    const logs: string[] = [];
    const mw = observeCashierAuth("POST /migration", checks, {
      enforce: () => false,
      log: (_t, m) => logs.push(m),
    });
    const r = await run(mw, { "x-real-ip": "1.2.3.4", "x-forwarded-for": "6.6.6.6, 1.2.3.4", "user-agent": "Dart/3.4" });
    expect(r.passed).toBe(true);
    expect(r.code).toBe(0);
    expect(logs[0]).toContain("tanpa kredensial");
    expect(logs[0]).toContain("ip=1.2.3.4");
    expect(logs[0]).toContain("Dart/3.4");
  });

  it("mode enforce: tanpa kredensial -> 401", async () => {
    const mw = observeCashierAuth("x", checks, { enforce: () => true, log: () => {} });
    const r = await run(mw, {});
    expect(r.passed).toBe(false);
    expect(r.code).toBe(401);
  });

  it("mode enforce: kode toko dan token sah tetap lolos", async () => {
    const mw = observeCashierAuth("x", checks, { enforce: () => true, log: () => {} });
    expect((await run(mw, { store: STORE_RAW })).passed).toBe(true);
    expect((await run(mw, { authorization: "Bearer valid" })).passed).toBe(true);
  });

  it("kredensial sah tidak dicatat satu per satu", async () => {
    const logs: string[] = [];
    const mw = observeCashierAuth("x", checks, { enforce: () => false, log: (_t, m) => logs.push(m) });
    await run(mw, { store: STORE_RAW });
    await run(mw, { authorization: "Bearer valid" });
    expect(logs).toHaveLength(0);
  });

  it("log tanpa kredensial dibatasi 20 per jam, ringkasan menghitung semuanya", async () => {
    const logs: string[] = [];
    const mw: any = observeCashierAuth("POST /migration", checks, {
      enforce: () => false,
      log: (_t, m) => logs.push(m),
    });
    for (let i = 0; i < 30; i++) await run(mw, {});
    await run(mw, { store: STORE_RAW });
    await run(mw, { authorization: "Bearer valid" });
    expect(logs.filter((l) => l.includes("tanpa kredensial"))).toHaveLength(20);

    mw.flush();
    const summary = logs[logs.length - 1];
    expect(summary).toContain("token=1 store=1 none=30");
    expect(summary).toContain("(amati)");
  });

  it("ringkasan otomatis keluar setelah satu jam", async () => {
    let t = 0;
    const logs: string[] = [];
    const mw = observeCashierAuth("x", checks, {
      enforce: () => false,
      log: (_t, m) => logs.push(m),
      now: () => t,
    });
    await run(mw, { store: STORE_RAW });
    t = 61 * 60 * 1000;
    await run(mw, { store: STORE_RAW });
    expect(logs.some((l) => l.includes("1 jam: token=0 store=1 none=0"))).toBe(true);
  });
});
