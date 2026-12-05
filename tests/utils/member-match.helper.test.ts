import { memberCodePattern, pickMember } from "../../src/utils/member-match.helper";

/*
  Nota member yang tersangkut karena beda huruf besar/kecil (S1037 vs s1037)
  harus masuk — tapi kode yang ambigu tidak boleh ditebak, supaya belanja
  tidak tercatat atas nama orang lain.
*/
const m = (id: string, code: string) => ({ _id: id, code });

describe("pickMember", () => {
  it("yang persis sama didahulukan", () => {
    expect(pickMember("S1037", [m("a", "s1037"), m("b", "S1037")])?._id).toBe("b");
  });

  it("beda huruf besar/kecil tetap cocok bila hanya satu kandidat", () => {
    expect(pickMember("S1037", [m("raouf", "s1037")])?._id).toBe("raouf");
  });

  it("spasi di ujung diabaikan", () => {
    expect(pickMember("C1105", [m("michael", "C1105 ")])?._id).toBe("michael");
  });

  it("kandidat ganda setelah dinormalkan TIDAK ditebak", () => {
    expect(pickMember("U1422", [m("x", "u1422"), m("y", "u1422 ")])).toBeNull();
  });

  it("kode kembar persis tetap seperti perilaku lama (yang pertama)", () => {
    expect(pickMember("R1152", [m("1", "R1152"), m("2", "R1152")])?._id).toBe("1");
  });

  it("tambahan teks seperti ' new' tidak dicocokkan diam-diam", () => {
    expect(pickMember("R1213", [m("hazmi", "R1213 new")])).toBeNull();
  });

  it("tanpa member -> null", () => {
    expect(pickMember(null, [m("a", "S1")])).toBeNull();
    expect(pickMember("S9", [])).toBeNull();
  });
});

describe("memberCodePattern", () => {
  it("mencocokkan beda huruf dan spasi, tapi tidak awalan/akhiran lain", () => {
    const p = memberCodePattern("S1037");
    expect(p.test("s1037")).toBe(true);
    expect(p.test(" S1037 ")).toBe(true);
    expect(p.test("S10370")).toBe(false);
    expect(p.test("XS1037")).toBe(false);
  });

  it("karakter regex di kode tidak bisa dipakai menyisipkan pola", () => {
    const p = memberCodePattern("S1.*");
    expect(p.test("S1037")).toBe(false);
    expect(p.test("s1.*")).toBe(true);
  });
});
