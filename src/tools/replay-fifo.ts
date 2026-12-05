/**
 * Replay FIFO / HPP sejak titik potong — alat sekali pakai (Des 2026).
 *
 * Konteks lengkap ada di src/utils/fifo-replay.helper.ts. Ringkasnya: sejak
 * pertengahan Desember 2024 nota ber-member tidak pernah membuat stock-out,
 * dan Daniel memilih replay penuh supaya HPP semua nota sesudah titik itu
 * benar — termasuk nota non-member yang selama ini memakan lapisan yang
 * salah.
 *
 * Pemakaian (di server, dari folder repo, SETELAH `npm run build`):
 *
 *   # 1. Cek saja — HANYA MEMBACA, aman saat toko buka.
 *   node dist/tools/replay-fifo.js --db Cstyle
 *
 *   # 2. Terapkan — worker WAJIB dimatikan dulu, dan backup dulu.
 *   node dist/tools/replay-fifo.js --db Cstyle --apply --produksi
 *
 * Pilihan:
 *   --db <nama>        database (wajib)
 *   --cutoff <id|ISO>  titik potong; bawaan: nota member pertama sejak
 *                      Nov 2024 yang tidak punya stock-out
 *   --apply            tulis hasilnya
 *   --produksi         wajib bila --db Cstyle dan --apply
 *   --laporan <path>   simpan laporan JSON
 *
 * Yang DIGANTI (himpunan R):
 *   - stock-out milik nota yang _id-nya >= titik potong, dan
 *   - stock-out tanpa nota (invoice, penyesuaian) yang _id-nya >= titik potong.
 * Semua stock-out lain DIPERTAHANKAN dan menentukan sisa awal tiap lapisan.
 *
 * Aman diulang: R dihitung ulang setiap kali, stock-out baru menyimpan
 * `replayKey` sehingga urutannya sama pada putaran berikutnya, dan kartu stok
 * hanya ditambahkan untuk nota yang belum punya.
 */

import mongoose from "mongoose";
import fs from "fs";
import {
  ReplayDemand,
  ReplayStockIn,
  ReplayStockOut,
  replayItem,
  totalCost,
} from "../utils/fifo-replay.helper";

const { MongoClient, ObjectId } = mongoose.mongo;
type OID = InstanceType<typeof ObjectId>;

const MONGO_URL = process.env.MONGO_URL || "mongodb://127.0.0.1:27017";

// ------------------------------------------------------------------ argumen
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}
const flag = (name: string) => process.argv.includes(name);

const DB = arg("--db");
const APPLY = flag("--apply");
const PRODUKSI = flag("--produksi");
const CUTOFF_ARG = arg("--cutoff");
const LAPORAN = arg("--laporan");

const log = (...a: unknown[]) => console.log("[replay]", ...a);
const rupiah = (n: number) => "Rp " + Math.round(n).toLocaleString("id-ID");

function stop(msg: string): never {
  console.error("[replay] BERHENTI:", msg);
  process.exit(1);
}

const hex = (v: any): string | null => (v == null ? null : v.toString());

// ------------------------------------------------------------------- utama
async function main() {
  if (!DB) stop("--db wajib diisi (mis. --db Cstyle)");
  if (APPLY && DB === "Cstyle" && !PRODUKSI) {
    stop("menulis ke database produksi butuh --produksi juga");
  }

  const client = await MongoClient.connect(MONGO_URL);
  const db = client.db(DB);

  const bills = db.collection("bills");
  const stockIns = db.collection("stock-ins");
  const stockOuts = db.collection("stock-outs");
  const stockCards = db.collection("stock-cards");

  if (APPLY && PRODUKSI) {
    await guardWorkerStopped();
  }

  // ------------------------------------------------------ 1. titik potong
  const cutoff = await findCutoff(bills, stockOuts);
  const cutKey = cutoff.toHexString();
  log(`titik potong: ${cutKey} (${cutoff.getTimestamp().toISOString()})`);

  // Himpunan R (diganti) dalam bentuk filter MongoDB.
  const filterR = {
    $or: [
      { billID: { $ne: null, $gte: cutoff } },
      { billID: null, _id: { $gte: cutoff } },
    ],
  };

  // ------------------------------------------------- 2. lapisan stock-in
  log("membaca stock-in…");
  const allIns = await stockIns
    .find({}, { projection: { itemID: 1, date: 1, quantity: 1, price: 1, residue: 1 } })
    .toArray();

  const priceOf = new Map<string, number>();
  for (const s of allIns) priceOf.set(s._id.toHexString(), s.price ?? 0);

  // Konsumsi yang DIPERTAHANKAN per lapisan, dan konsumsi total (untuk
  // memeriksa seberapa jauh `residue` sekarang sudah melenceng).
  log("menghitung konsumsi yang dipertahankan…");
  const kept = await sumByStockIn(stockOuts, { $nor: [filterR] });
  const all = await sumByStockIn(stockOuts, {});

  const currentResidue = new Map<string, number>();
  for (const s of allIns) currentResidue.set(s._id.toHexString(), s.residue ?? 0);

  let residueDrift = 0;
  let negativeStart = 0;
  for (const s of allIns) {
    const id = s._id.toHexString();
    if ((s.quantity ?? 0) - (all.get(id) ?? 0) !== (s.residue ?? 0)) residueDrift++;
  }

  const insByItem = new Map<string, ReplayStockIn[]>();
  for (const s of allIns) {
    const id = s._id.toHexString();
    const item = hex(s.itemID)!;
    const list = insByItem.get(item) ?? [];
    list.push({
      id,
      key: id,
      date: s.date instanceof Date ? s.date : new Date(s.date ?? s._id.getTimestamp()),
      quantity: s.quantity ?? 0,
      price: s.price ?? 0,
      residueStart: (s.quantity ?? 0) - (kept.get(id) ?? 0),
    });
    if ((s.quantity ?? 0) - (kept.get(id) ?? 0) < 0) negativeStart++;
    insByItem.set(item, list);
  }

  // ------------------------------------------------ 3. permintaan: nota
  log("membaca nota sesudah titik potong…");
  const demandsByItem = new Map<string, ReplayDemand[]>();
  const push = (item: string, d: ReplayDemand) => {
    const list = demandsByItem.get(item) ?? [];
    list.push(d);
    demandsByItem.set(item, list);
  };

  const billInfo = new Map<string, { member: boolean; storeID: string | null; date: Date; items: { itemID: string; quantity: number }[] }>();
  let billCount = 0;
  let memberBillCount = 0;

  const billCursor = bills.find(
    { _id: { $gte: cutoff }, isDelete: { $ne: true } },
    { projection: { date: 1, storeID: 1, memberID: 1, "items.itemID": 1, "items.quantity": 1 } }
  );
  for await (const b of billCursor) {
    const id = b._id.toHexString();
    const member = b.memberID != null;
    billCount++;
    if (member) memberBillCount++;

    const items = (b.items ?? []).map((x: any) => ({
      itemID: hex(x.itemID)!,
      quantity: x.quantity ?? 0,
    }));
    billInfo.set(id, { member, storeID: hex(b.storeID), date: b.date, items });

    for (const x of items) {
      push(x.itemID, {
        key: id,
        date: b.date,
        quantity: x.quantity,
        billID: id,
        invoiceID: null,
        adjustmentEventID: null,
        storeID: hex(b.storeID),
      });
    }
  }

  // ------------------------- 4. permintaan: invoice dan penyesuaian (non-nota)
  log("membaca stock-out non-nota sesudah titik potong…");
  const groups = new Map<string, ReplayDemand & { item: string }>();
  const nonBillCursor = stockOuts.find(
    { billID: null, _id: { $gte: cutoff } },
    { projection: { itemID: 1, quantity: 1, date: 1, invoiceID: 1, adjustmentEventID: 1, replayKey: 1 } }
  );
  for await (const so of nonBillCursor) {
    const item = hex(so.itemID)!;
    const invoiceID = hex(so.invoiceID);
    const adjustmentEventID = hex(so.adjustmentEventID);
    const date: Date = so.date;
    // Satu peristiwa = satu dokumen sumber + barang + tanggal. Pecahannya ke
    // beberapa lapisan digabung kembali menjadi satu permintaan.
    const sumber = invoiceID ?? adjustmentEventID ?? `tanpa-sumber:${so._id.toHexString()}`;
    const gkey = `${sumber}|${item}|${date ? new Date(date).getTime() : ""}`;
    const key: string = so.replayKey ?? so._id.toHexString();

    const g = groups.get(gkey);
    if (!g) {
      groups.set(gkey, {
        item,
        key,
        date,
        quantity: so.quantity ?? 0,
        billID: null,
        invoiceID,
        adjustmentEventID,
        storeID: null,
      });
    } else {
      g.quantity += so.quantity ?? 0;
      if (key < g.key) g.key = key;
    }
  }
  for (const g of groups.values()) {
    const { item, ...d } = g;
    push(item, d);
  }

  // Biaya lama himpunan R, untuk perbandingan.
  const oldR = await sumByStockIn(stockOuts, filterR);
  let oldCost = 0;
  let oldQty = 0;
  for (const [id, q] of oldR) {
    oldCost += q * (priceOf.get(id) ?? 0);
    oldQty += q;
  }

  // ------------------------------------------------------------ 5. replay
  log("replay per barang…");
  const items = new Set<string>([...insByItem.keys(), ...demandsByItem.keys()]);
  const results = new Map<string, { outs: ReplayStockOut[]; residue: Map<string, number> }>();

  let newCost = 0;
  let newQty = 0;
  let memberCost = 0;
  let lateFilled = 0;
  const shortages: { itemID: string; demandKey: string; quantity: number }[] = [];
  let residueChanges = 0;

  for (const item of items) {
    const ins = insByItem.get(item) ?? [];
    const dem = demandsByItem.get(item) ?? [];
    const r = replayItem(ins, dem, cutKey);

    for (const so of r.stockOuts) {
      const c = so.quantity * (priceOf.get(so.stockInID) ?? 0);
      newCost += c;
      newQty += so.quantity;
      if (so.billID && billInfo.get(so.billID)?.member) memberCost += c;
    }
    lateFilled += r.lateFilled;
    for (const s of r.shortages) shortages.push({ itemID: item, ...s });

    for (const [id, v] of r.residue) if (currentResidue.get(id) !== v) residueChanges++;

    results.set(item, { outs: r.stockOuts, residue: r.residue });
  }

  // ------------------------------------------------- 6. kartu stok yang hilang
  const billsWithCard = new Set(
    (await stockCards.distinct("billID", { billID: { $gte: cutoff } })).map((x: any) => x.toString())
  );
  const missingCards: any[] = [];
  for (const [id, b] of billInfo) {
    if (billsWithCard.has(id)) continue;
    for (const x of b.items) {
      missingCards.push({
        itemID: new ObjectId(x.itemID),
        storeID: b.storeID ? new ObjectId(b.storeID) : null,
        quantity: x.quantity,
        date: b.date,
        billID: new ObjectId(id),
        invoiceID: null,
        adjustmentEventID: null,
        goodReceiptID: null,
        deliverySlipID: null,
      });
    }
  }

  // ----------------------------------------------------------- 7. laporan
  const laporan = {
    database: DB,
    titikPotong: { id: cutKey, waktu: cutoff.getTimestamp().toISOString() },
    nota: { total: billCount, member: memberBillCount },
    stockOut: {
      lama: { jumlahBarang: oldQty, hpp: Math.round(oldCost) },
      baru: { jumlahBarang: newQty, hpp: Math.round(newCost), hppNotaMember: Math.round(memberCost) },
    },
    kekurangan: { tertutupBelakangan: lateFilled, tidakTertutup: shortages.length, contoh: shortages.slice(0, 20) },
    stockIn: {
      total: allIns.length,
      residueBerubah: residueChanges,
      residueSekarangMelenceng: residueDrift,
      sisaAwalMinus: negativeStart,
    },
    kartuStokDitambah: missingCards.length,
  };

  console.log("");
  console.log("================ LAPORAN REPLAY FIFO ================");
  console.log(`Database            : ${DB}`);
  console.log(`Titik potong        : ${laporan.titikPotong.waktu}`);
  console.log(`Nota diputar ulang  : ${billCount.toLocaleString("id-ID")} (member ${memberBillCount.toLocaleString("id-ID")})`);
  console.log(`Barang keluar LAMA  : ${oldQty.toLocaleString("id-ID")} unit, HPP ${rupiah(oldCost)}`);
  console.log(`Barang keluar BARU  : ${newQty.toLocaleString("id-ID")} unit, HPP ${rupiah(newCost)}`);
  console.log(`  di antaranya member: HPP ${rupiah(memberCost)}`);
  console.log(`Selisih HPP         : ${rupiah(newCost - oldCost)}`);
  console.log(`Kekurangan stok     : ${lateFilled.toLocaleString("id-ID")} unit tertutup belakangan, ${shortages.length} baris tidak tertutup`);
  console.log(`Residue berubah     : ${residueChanges.toLocaleString("id-ID")} dari ${allIns.length.toLocaleString("id-ID")} stock-in`);
  console.log(`Residue melenceng   : ${residueDrift.toLocaleString("id-ID")} stock-in (sebelum replay, sisa ≠ masuk − keluar)`);
  console.log(`Sisa awal minus     : ${negativeStart.toLocaleString("id-ID")} stock-in (stock-out lama melebihi jumlah masuk)`);
  console.log(`Kartu stok ditambah : ${missingCards.length.toLocaleString("id-ID")} baris`);
  console.log("=====================================================");

  if (LAPORAN) {
    fs.writeFileSync(LAPORAN, JSON.stringify(laporan, null, 2));
    log(`laporan tersimpan: ${LAPORAN}`);
  }

  if (!APPLY) {
    log("mode cek — TIDAK ada yang ditulis. Tambahkan --apply untuk menerapkan.");
    await client.close();
    return;
  }

  // ---------------------------------------------------------- 8. terapkan
  log("MENERAPKAN…");
  let n = 0;
  for (const [item, r] of results) {
    const itemOid = new ObjectId(item);

    await stockOuts.deleteMany({ itemID: itemOid, ...filterR });

    if (r.outs.length > 0) {
      await stockOuts.insertMany(
        r.outs.map((so) => ({
          itemID: itemOid,
          quantity: so.quantity,
          date: so.date,
          billID: so.billID ? new ObjectId(so.billID) : null,
          adjustmentEventID: so.adjustmentEventID ? new ObjectId(so.adjustmentEventID) : null,
          invoiceID: so.invoiceID ? new ObjectId(so.invoiceID) : null,
          stockInID: new ObjectId(so.stockInID),
          replayKey: so.replayKey,
        })),
        { ordered: false }
      );
    }

    const ops = [...r.residue].map(([id, residue]) => ({
      updateOne: { filter: { _id: new ObjectId(id) }, update: { $set: { residue } } },
    }));
    if (ops.length > 0) await stockIns.bulkWrite(ops, { ordered: false });

    if (++n % 500 === 0) log(`  ${n}/${results.size} barang`);
  }

  for (let i = 0; i < missingCards.length; i += 1000) {
    await stockCards.insertMany(missingCards.slice(i, i + 1000), { ordered: false });
  }

  await db.collection("fifo-replays").insertOne({ at: new Date(), ...laporan });

  log(`selesai: ${results.size} barang ditulis ulang.`);
  await client.close();
}

// ---------------------------------------------------------------- bantuan
async function sumByStockIn(col: any, match: object): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const cursor = col.aggregate(
    [{ $match: match }, { $group: { _id: "$stockInID", q: { $sum: "$quantity" } } }],
    { allowDiskUse: true }
  );
  for await (const r of cursor) if (r._id) out.set(r._id.toString(), r.q);
  return out;
}

/**
 * Titik potong bawaan: nota member pertama sejak 1 Nov 2024 yang tidak punya
 * stock-out sama sekali. Belasan nota lepas sebelum itu (0–1 per bulan) bukan
 * bagian dari kerusakan ini dan sengaja tidak disentuh.
 */
async function findCutoff(bills: any, stockOuts: any): Promise<OID> {
  if (CUTOFF_ARG) {
    if (/^[0-9a-f]{24}$/i.test(CUTOFF_ARG)) return new ObjectId(CUTOFF_ARG);
    const t = new Date(CUTOFF_ARG);
    if (isNaN(t.getTime())) stop(`--cutoff tidak dikenali: ${CUTOFF_ARG}`);
    return ObjectId.createFromTime(Math.floor(t.getTime() / 1000));
  }

  const sejak = ObjectId.createFromTime(Math.floor(new Date("2024-11-01T00:00:00Z").getTime() / 1000));
  const member = await bills
    .find({ _id: { $gte: sejak }, memberID: { $ne: null }, isDelete: { $ne: true } }, { projection: { _id: 1 } })
    .sort({ _id: 1 })
    .toArray();
  if (member.length === 0) stop("tidak ada nota member sejak Nov 2024");

  const ada = new Set(
    (await stockOuts.distinct("billID", { billID: { $in: member.map((m: any) => m._id) } })).map((x: any) =>
      x.toString()
    )
  );
  const pertama = member.find((m: any) => !ada.has(m._id.toHexString()));
  if (!pertama) stop("semua nota member sejak Nov 2024 sudah punya stock-out — tidak ada yang perlu di-replay");
  return pertama._id;
}

/** Replay di produksi hanya boleh saat worker mati: dua penulis = data rusak. */
async function guardWorkerStopped() {
  const { Queue } = await import("bullmq");
  const q = new Queue("queue", { connection: { host: "localhost", port: 6379 } });
  const workers = await q.getWorkersCount();
  await q.close();
  if (workers > 0) {
    stop(`worker masih hidup (${workers}). Jalankan dulu: sudo systemctl stop cstyle-worker`);
  }
}

main().catch((e) => {
  console.error("[replay] GAGAL:", e);
  process.exit(1);
});
