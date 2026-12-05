import { UserModel } from "../../src/models/user.model";
import { sqlText } from "../../src/utils/sql-text.helper";

/*
  Dua aturan keamanan:
    1. Hash password TIDAK pernah ikut ke JSON — baik ke balasan API maupun
       ke cache Redis — tapi tetap ada di objeknya untuk login.
    2. Teks di perintah SQL kasir di-escape seluruhnya, bukan kutip pertama saja.
*/
describe("UserModel.toJSON", () => {
  const user = UserModel.fromMap({
    _id: "64c9aac2d0f5c286432a9463",
    name: "Kasir Satu",
    username: "kasir1",
    password: "$2b$12$abcdefghijklmnopqrstuv",
    isActive: true,
    code: "K001",
    accessLevel: 2,
  });

  it("JSON.stringify tidak memuat password", () => {
    const json = JSON.stringify(user);
    expect(json).not.toContain("password");
    expect(json).not.toContain("$2b$12$");
    expect(JSON.parse(json)).toMatchObject({ username: "kasir1", accessLevel: 2, isActive: true });
  });

  it("larik pengguna (balasan daftar) juga tanpa password", () => {
    expect(JSON.stringify([user, user])).not.toContain("$2b$12$");
  });

  it("password tetap ada di objek untuk pemeriksaan login", () => {
    expect(user.password).toBe("$2b$12$abcdefghijklmnopqrstuv");
  });
});

describe("sqlText", () => {
  it("menggandakan SEMUA tanda kutip", () => {
    expect(sqlText("Men's Kid's Pack")).toBe("Men''s Kid''s Pack");
  });

  it("nilai kosong menjadi string kosong", () => {
    expect(sqlText(null)).toBe("");
    expect(sqlText(undefined)).toBe("");
  });

  it("upaya menyisipkan perintah tetap jadi teks biasa", () => {
    const hasil = `VALUES ('${sqlText("x'); DROP TABLE product; --")}')`;
    expect(hasil).toBe("VALUES ('x''); DROP TABLE product; --')");
  });
});
