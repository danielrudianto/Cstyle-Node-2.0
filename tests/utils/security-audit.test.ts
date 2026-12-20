/*
  Aturan dari audit keamanan Des 2026:
    1. PUT /user: non-admin hanya boleh mengubah diri sendiri, tanpa naik level.
    2. Unggahan gambar: hanya JPG/PNG/WEBP, nama dari server, nama hapus aman.
    4. Kata kunci pencarian di-escape: tidak melempar, tidak bisa jadi pola.
    5. Login: diblokir setelah 10 gagal (IP+username) / 30 gagal (username),
       dibuka lagi setelah berhasil, dan mengalah kalau Redis galat.
    6. anyIntercept jalur token: pengguna nonaktif / tak dikenal ditolak.
*/

jest.mock("../../src/app", () => ({ redisClient: { get: jest.fn() } }));
jest.mock("../../src/utils/database.helper", () => ({ conn: {} }));

import * as JWT from "jsonwebtoken";
import { redisClient } from "../../src/app";
import AuthInterceptor from "../../src/interceptors/auth.interceptor";
import {
  clearLoginFailures,
  CounterStore,
  isLoginBlocked,
  LOGIN_MAX_FAILS,
  LOGIN_USER_MAX_FAILS,
  LOGIN_WINDOW_SECONDS,
  recordLoginFailure,
} from "../../src/utils/login-guard.helper";
import { escapeRegex, SEARCH_KEYWORD_MAX } from "../../src/utils/regex.helper";
import {
  imageFileFilter,
  imageFileName,
  isSafeFileName,
  uploadErrorMessage,
  IMAGE_SIZE_ERROR,
  IMAGE_TYPE_ERROR,
} from "../../src/utils/upload.helper";
import { canUpdateUser } from "../../src/utils/user-access.helper";

describe("1. canUpdateUser (PUT /user)", () => {
  const admin = { id: "a1", accessLevel: 4 };
  const staff = { id: "s1", accessLevel: 2 };

  it("admin boleh mengubah siapa saja, termasuk level", () => {
    expect(canUpdateUser(admin, { id: "s1", accessLevel: 4 })).toBe(true);
  });
  it("non-admin boleh mengubah dirinya sendiri tanpa ganti level", () => {
    expect(canUpdateUser(staff, { id: "s1", accessLevel: 2 })).toBe(true);
    expect(canUpdateUser(staff, { id: "s1", accessLevel: "2" })).toBe(true);
  });
  it("non-admin TIDAK boleh menaikkan levelnya sendiri", () => {
    expect(canUpdateUser(staff, { id: "s1", accessLevel: 4 })).toBe(false);
  });
  it("non-admin TIDAK boleh mengubah pengguna lain", () => {
    expect(canUpdateUser(staff, { id: "x9", accessLevel: 2 })).toBe(false);
  });
  it("pemanggil tak dikenal ditolak", () => {
    expect(canUpdateUser(null, { id: "s1", accessLevel: 2 })).toBe(false);
  });
});

describe("2. unggahan gambar", () => {
  it("nama berkas dibuat server dengan ekstensi dari daftar putih", () => {
    expect(imageFileName("image/jpeg", () => "abc")).toBe("abc.jpg");
    expect(imageFileName("image/png", () => "abc")).toBe("abc.png");
    expect(imageFileName("image/webp", () => "abc")).toBe("abc.webp");
  });
  it("jenis lain ditolak", () => {
    for (const t of ["text/html", "image/svg+xml", "application/javascript", ""]) {
      expect(imageFileName(t)).toBeNull();
      const cb = jest.fn();
      imageFileFilter({} as any, { mimetype: t }, cb);
      expect(cb.mock.calls[0][0]).toBeInstanceOf(Error);
    }
  });
  it("galat multer jadi pesan yang jelas", () => {
    expect(uploadErrorMessage({ code: "LIMIT_FILE_SIZE" })).toBe(IMAGE_SIZE_ERROR);
    expect(uploadErrorMessage(new Error(IMAGE_TYPE_ERROR))).toBe(IMAGE_TYPE_ERROR);
  });
  it("nama untuk dihapus: nama lama biasa diterima", () => {
    expect(isSafeFileName("foto barang (1).jpg")).toBe(true);
    expect(isSafeFileName("2f1c0d5e-aaaa.webp")).toBe(true);
  });
  it("nama untuk dihapus: jalan keluar folder ditolak", () => {
    for (const n of ["../.env", "..", "a/b.jpg", "a\\b.jpg", "x..y", "", "a\u0000.jpg", 123 as any]) {
      expect(isSafeFileName(n)).toBe(false);
    }
  });
});

describe("4. escapeRegex", () => {
  it("karakter khusus jadi huruf biasa", () => {
    const pola = new RegExp(escapeRegex("(a+)+$ [x] .*"), "i");
    expect(pola.test("cari (a+)+$ [x] .* di sini")).toBe(true);
    expect(pola.test("aaaa")).toBe(false);
  });
  it("tanda kurung tunggal tidak melempar lagi", () => {
    expect(() => new RegExp(escapeRegex("("), "i")).not.toThrow();
  });
  it("bukan teks dan teks terlalu panjang ditangani", () => {
    expect(escapeRegex(undefined)).toBe("");
    expect(escapeRegex({ $ne: 1 })).toBe("\\[object Object\\]");
    expect(escapeRegex("a".repeat(500)).length).toBe(SEARCH_KEYWORD_MAX);
  });
});

describe("5. pembatas login", () => {
  const memStore = () => {
    const data = new Map<string, number>();
    const ttl = new Map<string, number>();
    const store: CounterStore & { ttl: Map<string, number> } = {
      ttl,
      get: async (k) => (data.has(k) ? String(data.get(k)) : null),
      incr: async (k) => {
        const n = (data.get(k) || 0) + 1;
        data.set(k, n);
        return n;
      },
      expire: async (k, s) => void ttl.set(k, s),
      del: async (k) => {
        for (const x of Array.isArray(k) ? k : [k]) data.delete(x);
      },
    };
    return store;
  };

  it(`diblokir setelah ${LOGIN_MAX_FAILS} gagal dari IP + username yang sama`, async () => {
    const s = memStore();
    for (let i = 0; i < LOGIN_MAX_FAILS - 1; i++) await recordLoginFailure(s, "1.1.1.1", "kasir");
    expect(await isLoginBlocked(s, "1.1.1.1", "kasir")).toBe(false);
    await recordLoginFailure(s, "1.1.1.1", "kasir");
    expect(await isLoginBlocked(s, "1.1.1.1", "kasir")).toBe(true);
    expect(await isLoginBlocked(s, "2.2.2.2", "kasir")).toBe(false);
    expect(await isLoginBlocked(s, "1.1.1.1", "admin")).toBe(false);
  });

  it("username tidak peka huruf besar dan spasi", async () => {
    const s = memStore();
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) await recordLoginFailure(s, "1.1.1.1", " Kasir ");
    expect(await isLoginBlocked(s, "1.1.1.1", "kasir")).toBe(true);
  });

  it(`username diblokir setelah ${LOGIN_USER_MAX_FAILS} gagal dari IP berganti-ganti`, async () => {
    const s = memStore();
    for (let i = 0; i < LOGIN_USER_MAX_FAILS; i++) await recordLoginFailure(s, `10.0.0.${i}`, "admin");
    expect(await isLoginBlocked(s, "9.9.9.9", "admin")).toBe(true);
  });

  it("hitungan punya masa berlaku 15 menit", async () => {
    const s = memStore();
    await recordLoginFailure(s, "1.1.1.1", "kasir");
    expect([...s.ttl.values()].every((v) => v === LOGIN_WINDOW_SECONDS)).toBe(true);
    expect(s.ttl.size).toBe(2);
  });

  it("login berhasil menghapus hitungan", async () => {
    const s = memStore();
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) await recordLoginFailure(s, "1.1.1.1", "kasir");
    await clearLoginFailures(s, "1.1.1.1", "kasir");
    expect(await isLoginBlocked(s, "1.1.1.1", "kasir")).toBe(false);
  });

  it("Redis galat -> tidak memblokir dan tidak melempar", async () => {
    const rusak: CounterStore = {
      get: async () => { throw new Error("redis"); },
      incr: async () => { throw new Error("redis"); },
      expire: async () => undefined,
      del: async () => { throw new Error("redis"); },
    };
    expect(await isLoginBlocked(rusak, "1.1.1.1", "kasir")).toBe(false);
    await expect(recordLoginFailure(rusak, "1.1.1.1", "kasir")).resolves.toBeUndefined();
    await expect(clearLoginFailures(rusak, "1.1.1.1", "kasir")).resolves.toBeUndefined();
  });
});

describe("6. anyIntercept jalur token memeriksa status pengguna", () => {
  const KEY = "kunci-tes";
  const get = (redisClient as any).get as jest.Mock;

  beforeAll(() => {
    process.env.AUTHORIZATION_KEY = KEY;
  });

  async function call() {
    const token = JWT.sign({ id: "u1" }, KEY, { expiresIn: "1h" });
    const req: any = { headers: { authorization: `Bearer ${token}` }, body: {} };
    const res: any = { code: 0 };
    res.status = (c: number) => ((res.code = c), res);
    res.send = () => res;
    let passed = false;
    await AuthInterceptor.anyIntercept(req, res, () => (passed = true));
    return { passed, code: res.code };
  }

  it("pengguna aktif lolos", async () => {
    get.mockResolvedValueOnce(JSON.stringify({ isActive: true }));
    expect(await call()).toEqual({ passed: true, code: 0 });
  });
  it("pengguna nonaktif ditolak 401", async () => {
    get.mockResolvedValueOnce(JSON.stringify({ isActive: false }));
    expect(await call()).toEqual({ passed: false, code: 401 });
  });
  it("pengguna tidak ada di cache ditolak 401", async () => {
    get.mockResolvedValueOnce(null);
    expect(await call()).toEqual({ passed: false, code: 401 });
  });
  it("Redis galat -> 500, tidak lolos diam-diam", async () => {
    get.mockRejectedValueOnce(new Error("redis"));
    expect(await call()).toEqual({ passed: false, code: 500 });
  });
});

describe("pemasangan aturan di kode (cegah kembali ke cara lama)", () => {
  const fs = require("fs");
  const path = require("path");
  const root = path.join(__dirname, "../../src");
  const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

  it("setiap RegExp / $regex di repositories memakai escapeRegex", () => {
    const dir = path.join(root, "repositories");
    const pelanggar: string[] = [];
    for (const f of fs.readdirSync(dir)) {
      read(`repositories/${f}`)
        .split(/\r?\n/)
        .forEach((line: string, i: number) => {
          if (/^\s*(\*|\/\/)/.test(line)) return;
          if (/RegExp\(|\$regex/.test(line) && !line.includes("escapeRegex(")) pelanggar.push(`${f}:${i + 1}`);
        });
    }
    expect(pelanggar).toEqual([]);
  });

  it("PUT /user memasang userUpdateAllowed", () => {
    expect(read("routes/user.route.ts")).toMatch(/router\.put\(\s*"\/",\s*validate\(updateUserSchema\),\s*AccessInterceptor\.userUpdateAllowed/);
  });

  it("route gambar barang memakai itemImages, bukan originalname", () => {
    const src = read("routes/item.route.ts");
    expect(src).not.toContain("originalname");
    expect((src.match(/itemImages,/g) || []).length).toBe(2);
  });
});
