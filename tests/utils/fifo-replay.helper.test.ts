import {
  ReplayDemand,
  ReplayStockIn,
  replayItem,
  totalCost,
} from "../../src/utils/fifo-replay.helper";

/*
  Replay FIFO menulis ulang HPP dua tahun. Yang dijaga di sini:
    - urutan pemakaian lapisan sama dengan mesin aslinya (tanggal tertua dulu),
    - lapisan yang belum ada pada saat nota diproses TIDAK boleh dipakai,
    - sisa di titik potong dihormati,
    - jumlah yang keluar selalu sama dengan permintaan (tidak hilang, tidak
      ganda) — inilah yang rusak pada nota member,
    - hasilnya sama persis setiap kali dijalankan.
*/

// key ObjectId tiruan: 8 hex detik + 16 hex. Urutan string = urutan waktu.
const k = (n: number) => n.toString(16).padStart(8, "0") + "0000000000000000";
const CUT = k(100);

function sin(
  id: string,
  key: number,
  date: string,
  quantity: number,
  price: number,
  residueStart = quantity
): ReplayStockIn {
  return { id, key: k(key), date: new Date(date), quantity, price, residueStart };
}

function bill(key: number, quantity: number, id = `bill${key}`): ReplayDemand {
  return {
    key: k(key),
    date: new Date("2025-01-01"),
    quantity,
    billID: id,
    invoiceID: null,
    adjustmentEventID: null,
    storeID: "toko1",
  };
}

const sum = (xs: { quantity: number }[]) => xs.reduce((a, b) => a + b.quantity, 0);

describe("replayItem", () => {
  it("memakai lapisan bertanggal paling tua lebih dulu", () => {
    const r = replayItem(
      [
        sin("baru", 10, "2024-06-01", 10, 200),
        sin("lama", 20, "2024-01-01", 10, 100), // datang belakangan tapi bertanggal lebih tua
      ],
      [bill(150, 4)],
      CUT
    );

    expect(r.stockOuts).toHaveLength(1);
    expect(r.stockOuts[0].stockInID).toBe("lama");
    expect(r.residue.get("lama")).toBe(6);
    expect(r.residue.get("baru")).toBe(10);
  });

  it("memecah satu nota ke beberapa lapisan dan jumlahnya tetap utuh", () => {
    const r = replayItem(
      [sin("a", 10, "2024-01-01", 3, 100), sin("b", 20, "2024-02-01", 10, 150)],
      [bill(150, 5)],
      CUT
    );

    expect(r.stockOuts.map((s) => [s.stockInID, s.quantity])).toEqual([
      ["a", 3],
      ["b", 2],
    ]);
    expect(sum(r.stockOuts)).toBe(5);
    expect(totalCost(r.stockOuts, new Map([["a", 100], ["b", 150]]))).toBe(600);
  });

  it("menghormati sisa di titik potong untuk lapisan lama", () => {
    const r = replayItem(
      [sin("a", 10, "2024-01-01", 10, 100, 2), sin("b", 20, "2024-02-01", 10, 150, 10)],
      [bill(150, 5)],
      CUT
    );

    expect(r.stockOuts.map((s) => [s.stockInID, s.quantity])).toEqual([
      ["a", 2],
      ["b", 3],
    ]);
  });

  it("lapisan yang datang SESUDAH nota tidak dipakai nota itu", () => {
    const r = replayItem(
      [sin("lama", 10, "2024-01-01", 2, 100), sin("nanti", 300, "2023-01-01", 10, 50)],
      [bill(150, 2), bill(400, 1)],
      CUT
    );

    // Nota pertama hanya boleh memakai "lama" walau "nanti" bertanggal lebih tua.
    expect(r.stockOuts[0]).toMatchObject({ stockInID: "lama", quantity: 2, billID: "bill150" });
    // Nota kedua datang setelah "nanti" ada.
    expect(r.stockOuts[1]).toMatchObject({ stockInID: "nanti", quantity: 1, billID: "bill400" });
  });

  it("kekurangan dilunasi saat lapisan baru datang, bukan hilang", () => {
    const r = replayItem(
      [sin("a", 10, "2024-01-01", 2, 100), sin("b", 200, "2025-03-01", 10, 120)],
      [bill(150, 5)],
      CUT
    );

    expect(sum(r.stockOuts)).toBe(5);
    expect(r.lateFilled).toBe(3);
    expect(r.shortages).toHaveLength(0);
    expect(r.residue.get("b")).toBe(7);
  });

  it("kekurangan yang tidak pernah tertutup dilaporkan", () => {
    const r = replayItem([sin("a", 10, "2024-01-01", 2, 100)], [bill(150, 5)], CUT);

    expect(sum(r.stockOuts)).toBe(2);
    expect(r.shortages).toEqual([{ demandKey: k(150), quantity: 3 }]);
  });

  it("urutan pemrosesan mengikuti key, bukan urutan masukan", () => {
    const stok = [sin("a", 10, "2024-01-01", 1, 100), sin("b", 20, "2024-02-01", 1, 200)];
    const r = replayItem(stok, [bill(160, 1, "kedua"), bill(150, 1, "pertama")], CUT);

    expect(r.stockOuts.find((s) => s.billID === "pertama")!.stockInID).toBe("a");
    expect(r.stockOuts.find((s) => s.billID === "kedua")!.stockInID).toBe("b");
  });

  it("tanggal lapisan kembar diputus oleh key, sehingga hasilnya tetap", () => {
    const stok = [sin("y", 20, "2024-01-01", 1, 200), sin("x", 10, "2024-01-01", 1, 100)];
    const a = replayItem(stok, [bill(150, 1)], CUT);
    const b = replayItem([...stok].reverse(), [bill(150, 1)], CUT);

    expect(a.stockOuts[0].stockInID).toBe("x");
    expect(b.stockOuts).toEqual(a.stockOuts);
  });

  it("baris nol tidak menghasilkan stock-out", () => {
    const r = replayItem([sin("a", 10, "2024-01-01", 5, 100)], [bill(150, 0)], CUT);
    expect(r.stockOuts).toHaveLength(0);
    expect(r.residue.get("a")).toBe(5);
  });

  it("sisa akhir = jumlah masuk − jumlah keluar per lapisan", () => {
    const stok = [
      sin("a", 10, "2024-01-01", 7, 100, 4),
      sin("b", 150, "2025-01-01", 9, 110),
      sin("c", 250, "2025-02-01", 5, 120),
    ];
    const r = replayItem(stok, [bill(120, 3), bill(200, 6), bill(300, 4)], CUT);

    for (const s of stok) {
      const mulai = s.key < CUT ? s.residueStart : s.quantity;
      const keluar = sum(r.stockOuts.filter((o) => o.stockInID === s.id));
      expect(r.residue.get(s.id)).toBe(mulai - keluar);
    }
    expect(sum(r.stockOuts)).toBe(13);
  });
});

describe("replayItem — lapisan baru yang sudah terpakai sebagian", () => {
  it("lapisan sesudah titik potong mulai dari residueStart, bukan quantity", () => {
    // 3 unit dari lapisan ini sudah dipakai stock-out yang dipertahankan.
    const r = replayItem([sin("b", 200, "2025-01-01", 10, 100, 7)], [bill(300, 9)], CUT);

    expect(sum(r.stockOuts)).toBe(7);
    expect(r.shortages).toEqual([{ demandKey: k(300), quantity: 2 }]);
    expect(r.residue.get("b")).toBe(0);
  });
});

describe("replay penuh — urut tanggal dokumen", () => {
  const { documentKey } = require("../../src/utils/fifo-replay.helper");
  const tgl = (s: string) => new Date(s);
  const masuk = (id: string, date: string, qty: number, price: number): ReplayStockIn => ({
    id,
    key: documentKey(tgl(date), 0, id),
    date: tgl(date),
    quantity: qty,
    price,
    residueStart: qty,
  });
  const nota = (id: string, date: string, qty: number): ReplayDemand => ({
    key: documentKey(tgl(date), 1, id),
    date: tgl(date),
    quantity: qty,
    billID: id,
    invoiceID: null,
    adjustmentEventID: null,
    storeID: null,
  });

  it("barang masuk pada tanggal yang sama tersedia untuk nota hari itu", () => {
    const r = replayItem(
      [masuk("gr1", "2024-03-01T00:00:00Z", 5, 100)],
      [nota("n1", "2024-03-01T00:00:00Z", 2)],
      ""
    );
    expect(r.stockOuts).toEqual([expect.objectContaining({ stockInID: "gr1", quantity: 2 })]);
  });

  it("jumlah keluar mengikuti isi dokumen — bukan angka 2 dari migrasi lama", () => {
    // Migrasi Des 2024 mencatat setiap baris yang cukup dari satu lapisan
    // sebagai 2 unit. Replay penuh membaca jumlah dari nota, jadi 1 tetap 1
    // dan 5 tetap 5.
    const r = replayItem(
      [masuk("gr1", "2024-01-01T00:00:00Z", 100, 100)],
      [nota("n1", "2024-02-01T00:00:00Z", 1), nota("n2", "2024-02-02T00:00:00Z", 5)],
      ""
    );
    expect(r.stockOuts.map((s) => [s.billID, s.quantity])).toEqual([
      ["n1", 1],
      ["n2", 5],
    ]);
    expect(r.residue.get("gr1")).toBe(94);
  });

  it("penerimaan barang bertanggal mundur ikut dipakai sesuai tanggalnya", () => {
    // Dicatat belakangan tapi bertanggal 1 Feb: nota 10 Feb memakainya.
    const r = replayItem(
      [masuk("lama", "2024-01-01T00:00:00Z", 1, 100), masuk("susulan", "2024-02-01T00:00:00Z", 5, 90)],
      [nota("n1", "2024-01-05T00:00:00Z", 1), nota("n2", "2024-02-10T00:00:00Z", 2)],
      ""
    );
    expect(r.stockOuts.find((s) => s.billID === "n2")).toMatchObject({ stockInID: "susulan", quantity: 2 });
    expect(r.shortages).toHaveLength(0);
  });
});
