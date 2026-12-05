/**
 * Inti replay FIFO untuk SATU barang — murni, tanpa database, supaya bisa
 * diuji tuntas.
 *
 * LATAR BELAKANG (Des 2026). Sejak pertengahan Desember 2024 worker tidak
 * pernah tersambung ke Redis, sehingga setiap nota BER-MEMBER gagal sebelum
 * stock-out-nya dibuat: ±15.600 nota tidak pernah "memakan" lapisan stock-in.
 * Akibatnya HPP nota member kosong, dan nota non-member sesudahnya memakan
 * lapisan yang seharusnya sudah habis. Daniel memilih replay penuh sejak titik
 * potong, bukan menambal nota member saja (tambalan membuat lapisan terpakai
 * dua kali).
 *
 * CARA KERJA.
 *
 *   - Setiap peristiwa punya `key` = ObjectId hex. Urutan hex ObjectId sama
 *     dengan urutan waktu penyisipan (detik + pencacah), jadi replay
 *     memutar ulang peristiwa PERSIS dalam urutan aslinya:
 *       stock-in  -> _id stock-in       (kapan lapisan itu ada)
 *       nota      -> _id nota           (kapan nota masuk server)
 *       lainnya   -> _id stock-out asli terkecil dalam kelompoknya
 *   - Lapisan yang sudah ada sebelum titik potong mulai dengan `residueStart`
 *     (jumlah dikurangi stock-out yang DIPERTAHANKAN). Lapisan yang datang
 *     sesudahnya mulai penuh pada saat key-nya tercapai.
 *   - Pemilihan lapisan sama dengan StockService.insertStockOut(): lapisan
 *     ber-`date` paling tua yang masih bersisa. Pemecah seri ditambahkan
 *     (key stock-in), karena tanpa itu urutan MongoDB untuk tanggal kembar
 *     tidak dijamin — dan replay harus memberi hasil yang sama setiap kali.
 *   - Kalau stok tidak cukup, sisanya ditahan sebagai kekurangan dan dilunasi
 *     begitu lapisan baru datang (setara checkOverflow, tapi langsung).
 */

export interface ReplayStockIn {
  id: string;
  /** ObjectId hex — kapan lapisan ini mulai tersedia. */
  key: string;
  /** Tanggal lapisan; dasar urutan FIFO. */
  date: Date;
  quantity: number;
  price: number;
  /**
   * Sisa awal = quantity − stock-out yang DIPERTAHANKAN. Untuk lapisan lama
   * ini sisa di titik potong; untuk lapisan baru biasanya sama dengan quantity.
   */
  residueStart: number;
}

export interface ReplayDemand {
  /** ObjectId hex — urutan pemrosesan. */
  key: string;
  date: Date;
  quantity: number;
  billID: string | null;
  invoiceID: string | null;
  adjustmentEventID: string | null;
  storeID: string | null;
}

export interface ReplayStockOut {
  stockInID: string;
  quantity: number;
  date: Date;
  /** Key peristiwa asal — disimpan supaya replay ulang tetap berurutan sama. */
  replayKey: string;
  billID: string | null;
  invoiceID: string | null;
  adjustmentEventID: string | null;
}

export interface ReplayShortage {
  demandKey: string;
  quantity: number;
}

export interface ReplayResult {
  stockOuts: ReplayStockOut[];
  /** Sisa akhir per stock-in. */
  residue: Map<string, number>;
  /** Kekurangan yang sampai akhir tidak tertutup lapisan mana pun. */
  shortages: ReplayShortage[];
  /** Kekurangan yang tertutup oleh lapisan yang datang belakangan. */
  lateFilled: number;
}

interface Layer {
  s: ReplayStockIn;
  residue: number;
}

function layerOrder(a: Layer, b: Layer): number {
  const d = a.s.date.getTime() - b.s.date.getTime();
  if (d !== 0) return d;
  return a.s.key < b.s.key ? -1 : a.s.key > b.s.key ? 1 : 0;
}

export function replayItem(
  stockIns: ReplayStockIn[],
  demands: ReplayDemand[],
  cutoffKey: string
): ReplayResult {
  const residue = new Map<string, number>();
  const available: Layer[] = [];
  const stockOuts: ReplayStockOut[] = [];
  let lateFilled = 0;

  // Kekurangan yang menunggu lapisan baru, urut kemunculan.
  const pending: { d: ReplayDemand; quantity: number }[] = [];

  type Ev =
    | { kind: "in"; key: string; s: ReplayStockIn }
    | { kind: "out"; key: string; d: ReplayDemand };

  const events: Ev[] = [];
  for (const s of stockIns) {
    if (s.key < cutoffKey) {
      residue.set(s.id, s.residueStart);
      if (s.residueStart > 0) available.push({ s, residue: s.residueStart });
    } else {
      // Lapisan yang datang sesudah titik potong biasanya masih penuh, tapi
      // bisa sudah dipakai stock-out yang DIPERTAHANKAN (nota sebelum titik
      // potong yang job-nya baru jalan sesudahnya). Karena itu tetap mulai
      // dari residueStart, bukan quantity.
      residue.set(s.id, s.residueStart);
      events.push({ kind: "in", key: s.key, s });
    }
  }
  for (const d of demands) events.push({ kind: "out", key: d.key, d });

  // Key kembar (praktis tidak mungkin untuk ObjectId): barang masuk dulu.
  events.sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : a.kind === "in" ? -1 : 1
  );

  const take = (d: ReplayDemand, want: number): number => {
    let quantity = want;
    while (quantity > 0) {
      let best = -1;
      for (let i = 0; i < available.length; i++) {
        if (available[i].residue <= 0) continue;
        if (best === -1 || layerOrder(available[i], available[best]) < 0) best = i;
      }
      if (best === -1) break;

      const layer = available[best];
      const diambil = Math.min(layer.residue, quantity);
      layer.residue -= diambil;
      residue.set(layer.s.id, layer.residue);
      quantity -= diambil;

      stockOuts.push({
        stockInID: layer.s.id,
        quantity: diambil,
        date: d.date,
        replayKey: d.key,
        billID: d.billID,
        invoiceID: d.invoiceID,
        adjustmentEventID: d.adjustmentEventID,
      });

      if (layer.residue <= 0) available.splice(best, 1);
    }
    return quantity;
  };

  for (const ev of events) {
    if (ev.kind === "in") {
      if (ev.s.residueStart > 0) available.push({ s: ev.s, residue: ev.s.residueStart });

      // Lunasi kekurangan lama dulu, urut kemunculannya.
      while (pending.length > 0) {
        const p = pending[0];
        const sisa = take(p.d, p.quantity);
        lateFilled += p.quantity - sisa;
        if (sisa > 0) {
          p.quantity = sisa;
          break;
        }
        pending.shift();
      }
      continue;
    }

    if (ev.d.quantity <= 0) continue;
    const sisa = take(ev.d, ev.d.quantity);
    if (sisa > 0) pending.push({ d: ev.d, quantity: sisa });
  }

  return {
    stockOuts,
    residue,
    shortages: pending.map((p) => ({ demandKey: p.d.key, quantity: p.quantity })),
    lateFilled,
  };
}

/** Total HPP sekumpulan stock-out (jumlah × harga lapisan asalnya). */
export function totalCost(
  stockOuts: { stockInID: string; quantity: number }[],
  priceOf: Map<string, number>
): number {
  let total = 0;
  for (const so of stockOuts) total += so.quantity * (priceOf.get(so.stockInID) ?? 0);
  return total;
}

/**
 * Key urutan mode penuh: tanggal dokumen, lalu jenis (0 = barang masuk,
 * 1 = barang keluar — masuk didahulukan pada tanggal yang sama), lalu id
 * dokumen sebagai pemecah seri. toISOString() selalu sepanjang 24 karakter
 * dalam UTC, jadi urutan string sama dengan urutan waktu.
 */
export function documentKey(date: Date, kind: 0 | 1, id: string): string {
  return `${date.toISOString()}|${kind}|${id}`;
}
