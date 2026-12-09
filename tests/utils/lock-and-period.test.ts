import lock from "../../src/utils/lock.helper";
import { localDayStart } from "../../src/utils/period.helper";

/*
  1. Kunci kembar dalam satu permintaan tidak boleh mengunci dirinya sendiri.
     PL-CS-2026-12-0001 (7 Des): satu barang di dua baris harga berbeda ->
     kunci "<itemID>:" dua kali -> menunggu 20 detik -> galat 500.
  2. Papan status menghitung "hari ini" dari tengah malam waktu toko (WITA),
     dalam bentuk tanggal nota (00:00 UTC pada tanggal lokal).
*/
describe("lock — kunci kembar", () => {
  it("larik berisi kunci yang sama dua kali selesai seketika, bukan menunggu timeout", async () => {
    const mulai = Date.now();
    const hasil = await lock.acquire(["barang-x:", "barang-y:", "barang-x:"], async (done: any) => {
      done();
      return "ok";
    });
    expect(Date.now() - mulai).toBeLessThan(1000);
    expect(hasil).toBeUndefined(); // gaya callback: nilai dikembalikan lewat done()
  });

  it("tetap saling-kunci antarpermintaan", async () => {
    const urutan: string[] = [];
    const a = lock.acquire(["k1:"], async () => {
      urutan.push("a-mulai");
      await new Promise((r) => setTimeout(r, 50));
      urutan.push("a-selesai");
    });
    const b = lock.acquire(["k1:", "k1:"], async () => {
      urutan.push("b");
    });
    await Promise.all([a, b]);
    expect(urutan).toEqual(["a-mulai", "a-selesai", "b"]);
  });
});

describe("localDayStart", () => {
  it("pukul 07:00 WITA 9 Des = tanggal nota 9 Des, walau di UTC masih 8 Des", () => {
    const now = new Date("2026-12-08T23:00:00Z"); // 07:00 WITA, 9 Des
    expect(localDayStart(0, now).toISOString()).toBe("2026-12-09T00:00:00.000Z");
  });

  it("mundur N hari dari tengah malam lokal", () => {
    const now = new Date("2026-12-09T05:00:00Z"); // 13:00 WITA, 9 Des
    expect(localDayStart(6, now).toISOString()).toBe("2026-12-03T00:00:00.000Z");
    expect(localDayStart(29, now).toISOString()).toBe("2026-11-10T00:00:00.000Z");
  });
});
