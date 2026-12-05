/**
 * Replay FIFO / HPP — alat sekali pakai (Des 2026).
 *
 * Konteks inti ada di src/utils/fifo-replay.helper.ts. Dua kerusakan yang
 * dibereskan alat ini:
 *
 *   1. 5 Des 2024 ±21:00 WIB, migration.js membangun ulang SELURUH riwayat
 *      stock-in/stock-out (147.264 stock-out sekaligus) dengan salah ketik
 *      `quantity: 2` — setiap barang keluar yang cukup dari satu lapisan
 *      tercatat 2 unit, berapa pun jumlah aslinya. Residue-nya dikurangi dengan
 *      angka yang benar, jadi residue dan stock-out tidak lagi cocok.
 *   2. Sejak 6 Des 2024 worker tidak tersambung ke Redis, sehingga nota
 *      BER-MEMBER tidak pernah membuat stock-out sama sekali.
 *
 * DUA MODE.
 *
 *   --penuh   (yang dipakai) Semua stock-out dibuang dan dibangun ulang dari
 *             DOKUMEN SUMBER, diurutkan menurut TANGGAL DOKUMEN. Urutan waktu
 *             masuk server tidak bisa dipakai, karena migrasi menyisipkan
 *             seluruh riwayat dalam satu malam. FIFO menurut tanggal dokumen
 *             adalah FIFO akuntansi, dan memang itulah yang dimaksud migrasi.
 *               - stock-in   : semua, apa adanya (jumlah & harga dari
 *                              penerimaan barang / penyesuaian positif)
 *               - nota       : semua nota aktif, jumlah dari isi nota
 *               - penyesuaian: semua yang aktif, baris negatif
 *               - invoice    : jumlah dari stock-out yang dibuat worker
 *                              (benar); untuk invoice yang stock-out-nya
 *                              dibuat migrasi (salah), jumlah diambil dari
 *                              isi packing list-nya — persis sumber yang
 *                              dipakai migrasi.
 *
 *   (bawaan)  Replay sejak titik potong saja — urutan waktu masuk server.
 *             Dipertahankan untuk perbandingan; TIDAK membereskan kerusakan 1.
 *
 * Pemakaian (di server, dari folder repo, SETELAH build):
 *
 *   # Cek — HANYA MEMBACA
 *   node --max-old-space-size=1024 dist/tools/replay-fifo.js --db Cstyle --penuh
 *
 *   # Terapkan — worker WAJIB mati dulu, dan backup dulu
 *   node --max-old-space-size=1024 dist/tools/replay-fifo.js --db Cstyle --penuh --apply --produksi
 *
 * Pilihan lain:
 *   --kartu-sejak <ISO>    kartu stok nota ditambahkan hanya untuk nota sejak
 *                          tanggal ini (bawaan 2024-12-06 — periode bug member)
 *   --migrasi-sampai <ISO> stock-out dengan _id sebelum ini dianggap buatan
 *                          migrasi (bawaan 2024-12-06T00:00:00Z)
 *   --laporan <path>       simpan laporan JSON
 *
 * Aman diulang: mode penuh menghitung semuanya dari dokumen sumber, jadi
 * putaran kedua menghasilkan stock-out yang sama dan kartu stok tidak dobel.
 */

import mongoose from "mongoose";
import fs from "fs";
import {
  documentKey,
  ReplayDemand,
  ReplayStockIn,
  ReplayStockOut,
  replayItem,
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
const PENUH = flag("--penuh");
const CUTOFF_ARG = arg("--cutoff");
const LAPORAN = arg("--laporan");
const KARTU_SEJAK = new Date(arg("--kartu-sejak") ?? "2024-12-06T00:00:00Z");
const MIGRASI_SAMPAI = new Date(arg("--migrasi-sampai") ?? "2024-12-06T00:00:00Z");

const log = (...a: unknown[]) => console.log("[replay]", ...a);
const rupiah = (n: number) => "Rp " + Math.round(n).toLocaleString("id-ID");
const angka = (n: number) => n.toLocaleString("id-ID");

function stop(msg: string): never {
  console.error("[replay] BERHENTI:", msg);
  process.exit(1);
}

const hex = (v: any): string | null => (v == null ? null : v.toString());
const oidFromDate = (d: Date) => ObjectId.createFromTime(Math.floor(d.getTime() / 1000));

const dateKey = (date: Date | null | undefined, fallback: OID, kind: 0 | 1, id: string) =>
  documentKey(date instanceof Date && !isNaN(date.getTime()) ? date : fallback.getTimestamp(), kind, id);

interface Plan {
  cutKey: string;
  cutLabel: string;
  /** Stock-out yang akan DIGANTI. */
  filterR: object;
  insByItem: Map<string, ReplayStockIn[]>;
  demandsByItem: Map<string, ReplayDemand[]>;
  billInfo: Map<string, { member: boolean; storeID: string | null; date: Date; items: { itemID: string; quantity: number }[] }>;
  catatan: Record<string, number>;
}

// ------------------------------------------------------------------- utama
async function main() {
  if (!DB) stop("--db wajib diisi (mis. --db Cstyle)");
  if (APPLY && DB === "Cstyle" && !PRODUKSI) stop("menulis ke database produksi butuh --produksi juga");

  const client = await MongoClient.connect(MONGO_URL);
  const db = client.db(DB);
  const stockIns = db.collection("stock-ins");
  const stockOuts = db.collection("stock-outs");
  const stockCards = db.collection("stock-cards");

  if (APPLY && PRODUKSI) await guardWorkerStopped();

  log("membaca stock-in…");
  const allIns = await stockIns
    .find({}, { projection: { itemID: 1, date: 1, quantity: 1, price: 1, residue: 1 } })
    .toArray();

  const priceOf = new Map<string, number>();
  const currentResidue = new Map<string, number>();
  for (const s of allIns) {
    priceOf.set(s._id.toHexString(), s.price ?? 0);
    currentResidue.set(s._id.toHexString(), s.residue ?? 0);
  }

  const plan = PENUH ? await planFull(db, allIns) : await planFromCutoff(db, allIns);
  log(`mulai replay: ${plan.cutLabel}`);

  // Biaya & jumlah LAMA dari stock-out yang akan diganti, untuk perbandingan.
  const oldR = await sumByStockIn(stockOuts, plan.filterR);
  let oldCost = 0;
  let oldQty = 0;
  for (const [id, q] of oldR) {
    oldCost += q * (priceOf.get(id) ?? 0);
    oldQty += q;
  }

  // -------------------------------------------------------------- replay
  log("replay per barang…");
  const items = new Set<string>([...plan.insByItem.keys(), ...plan.demandsByItem.keys()]);
  const results = new Map<string, { outs: ReplayStockOut[]; residue: Map<string, number> }>();

  let newCost = 0;
  let newQty = 0;
  let memberCost = 0;
  let lateFilled = 0;
  let shortageQty = 0;
  const shortages: { itemID: string; demandKey: string; quantity: number }[] = [];
  let residueChanges = 0;
  let demandQty = 0;

  for (const item of items) {
    const dem = plan.demandsByItem.get(item) ?? [];
    for (const d of dem) demandQty += Math.max(0, d.quantity);

    const r = replayItem(plan.insByItem.get(item) ?? [], dem, plan.cutKey);

    for (const so of r.stockOuts) {
      const c = so.quantity * (priceOf.get(so.stockInID) ?? 0);
      newCost += c;
      newQty += so.quantity;
      if (so.billID && plan.billInfo.get(so.billID)?.member) memberCost += c;
    }
    lateFilled += r.lateFilled;
    for (const s of r.shortages) {
      shortages.push({ itemID: item, ...s });
      shortageQty += s.quantity;
    }
    for (const [id, v] of r.residue) if (currentResidue.get(id) !== v) residueChanges++;

    results.set(item, { outs: r.stockOuts, residue: r.residue });
  }

  // ------------------------------------------------- kartu stok yang hilang
  const kartuSejakOid = oidFromDate(KARTU_SEJAK);
  const billsWithCard = new Set(
    (await stockCards.distinct("billID", { billID: { $gte: kartuSejakOid } })).map((x: any) => x.toString())
  );
  const missingCards: any[] = [];
  for (const [id, b] of plan.billInfo) {
    if (b.date < KARTU_SEJAK || billsWithCard.has(id)) continue;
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

  // -------------------------------------------------------------- laporan
  const laporan = {
    database: DB,
    mode: PENUH ? "penuh" : "sejak-titik-potong",
    mulai: plan.cutLabel,
    catatan: plan.catatan,
    barangKeluar: {
      diminta: demandQty,
      lama: { unit: oldQty, hpp: Math.round(oldCost) },
      baru: { unit: newQty, hpp: Math.round(newCost), hppNotaMember: Math.round(memberCost) },
    },
    kekurangan: {
      tertutupBelakangan: lateFilled,
      tidakTertutupUnit: shortageQty,
      tidakTertutupBaris: shortages.length,
      contoh: shortages.slice(0, 20),
    },
    stockIn: { total: allIns.length, residueBerubah: residueChanges },
    kartuStokDitambah: missingCards.length,
  };

  console.log("");
  console.log("================ LAPORAN REPLAY FIFO ================");
  console.log(`Database            : ${DB}   (mode ${laporan.mode})`);
  console.log(`Mulai               : ${plan.cutLabel}`);
  for (const [k, v] of Object.entries(plan.catatan)) console.log(`  ${k.padEnd(18)}: ${angka(v)}`);
  console.log(`Barang keluar diminta: ${angka(demandQty)} unit (dari dokumen sumber)`);
  console.log(`Barang keluar LAMA  : ${angka(oldQty)} unit, HPP ${rupiah(oldCost)}`);
  console.log(`Barang keluar BARU  : ${angka(newQty)} unit, HPP ${rupiah(newCost)}`);
  console.log(`  di antaranya member: HPP ${rupiah(memberCost)}`);
  console.log(`Selisih HPP         : ${rupiah(newCost - oldCost)}`);
  console.log(`Kekurangan stok     : ${angka(lateFilled)} unit tertutup belakangan`);
  console.log(`                      ${angka(shortageQty)} unit (${angka(shortages.length)} baris) TIDAK pernah tertutup`);
  console.log(`Residue berubah     : ${angka(residueChanges)} dari ${angka(allIns.length)} stock-in`);
  console.log(`Kartu stok ditambah : ${angka(missingCards.length)} baris (nota sejak ${KARTU_SEJAK.toISOString().slice(0, 10)})`);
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

  // ------------------------------------------------------------ terapkan
  log("MENERAPKAN…");
  let n = 0;
  for (const [item, r] of results) {
    const itemOid = new ObjectId(item);

    await stockOuts.deleteMany({ itemID: itemOid, ...plan.filterR });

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

  // Mode penuh: stock-out yang barangnya tidak muncul di mana pun (mis. milik
  // dokumen yang sudah dibatalkan) ikut dibuang, supaya koleksinya persis
  // sama dengan hasil replay.
  if (PENUH) {
    const sisa = await stockOuts.deleteMany({ itemID: { $nin: [...results.keys()].map((x) => new ObjectId(x)) } });
    if (sisa.deletedCount) log(`stock-out yatim dibuang: ${sisa.deletedCount}`);
  }

  for (let i = 0; i < missingCards.length; i += 1000) {
    await stockCards.insertMany(missingCards.slice(i, i + 1000), { ordered: false });
  }

  await db.collection("fifo-replays").insertOne({ at: new Date(), ...laporan });
  log(`selesai: ${results.size} barang ditulis ulang.`);
  await client.close();
}

// ============================================================== mode penuh
async function planFull(db: any, allIns: any[]): Promise<Plan> {
  const catatan: Record<string, number> = {};
  const insByItem = new Map<string, ReplayStockIn[]>();
  const demandsByItem = new Map<string, ReplayDemand[]>();
  const push = <T>(m: Map<string, T[]>, k: string, v: T) => {
    const l = m.get(k) ?? [];
    l.push(v);
    m.set(k, l);
  };

  for (const s of allIns) {
    const id = s._id.toHexString();
    push(insByItem, hex(s.itemID)!, {
      id,
      key: dateKey(s.date, s._id, 0, id),
      date: s.date instanceof Date ? s.date : s._id.getTimestamp(),
      quantity: s.quantity ?? 0,
      price: s.price ?? 0,
      residueStart: s.quantity ?? 0,
    });
  }

  // ---- nota
  log("membaca semua nota aktif…");
  const billInfo: Plan["billInfo"] = new Map();
  let nota = 0;
  let notaMember = 0;
  for await (const b of db.collection("bills").find(
    { isDelete: { $ne: true } },
    { projection: { date: 1, storeID: 1, memberID: 1, "items.itemID": 1, "items.quantity": 1 } }
  )) {
    const id = b._id.toHexString();
    const member = b.memberID != null;
    nota++;
    if (member) notaMember++;
    const items = (b.items ?? []).map((x: any) => ({ itemID: hex(x.itemID)!, quantity: x.quantity ?? 0 }));
    billInfo.set(id, { member, storeID: hex(b.storeID), date: b.date, items });
    const key = dateKey(b.date, b._id, 1, id);
    for (const x of items) {
      push(demandsByItem, x.itemID, {
        key,
        date: b.date,
        quantity: x.quantity,
        billID: id,
        invoiceID: null,
        adjustmentEventID: null,
        storeID: hex(b.storeID),
      });
    }
  }
  catatan.nota = nota;
  catatan.notaMember = notaMember;

  // ---- penyesuaian (baris negatif = barang keluar)
  let penyesuaian = 0;
  for await (const a of db.collection("adjustment-events").find(
    { isDelete: { $ne: true } },
    { projection: { date: 1, storeID: 1, items: 1 } }
  )) {
    const id = a._id.toHexString();
    const key = dateKey(a.date, a._id, 1, id);
    for (const x of a.items ?? []) {
      if (!(x.quantity < 0)) continue;
      penyesuaian++;
      push(demandsByItem, hex(x.itemID)!, {
        key,
        date: a.date,
        quantity: Math.abs(x.quantity),
        billID: null,
        invoiceID: null,
        adjustmentEventID: id,
        storeID: hex(a.storeID),
      });
    }
  }
  catatan.barisPenyesuaian = penyesuaian;

  // ---- invoice
  // Stock-out invoice buatan worker (sesudah migrasi) jumlahnya benar; yang
  // buatan migrasi kena bug `quantity: 2`. Invoice yang menyentuh migrasi
  // dihitung ulang dari packing list — sumber yang dipakai migrasi itu sendiri.
  const invoices = new Map<string, any>();
  for await (const inv of db.collection("invoices").find(
    { isDelete: { $ne: true } },
    { projection: { date: 1, packingListID: 1 } }
  )) {
    invoices.set(inv._id.toHexString(), inv);
  }

  const migrasiOid = oidFromDate(MIGRASI_SAMPAI);
  const invGroups = new Map<string, { inv: string; item: string; quantity: number; date: Date }>();
  const invMigrasi = new Set<string>();
  for await (const so of db.collection("stock-outs").find(
    { billID: null, invoiceID: { $ne: null } },
    { projection: { invoiceID: 1, itemID: 1, quantity: 1, date: 1 } }
  )) {
    const inv = hex(so.invoiceID)!;
    if (!invoices.has(inv)) continue; // invoice batal / hilang: tidak ada barang keluar
    if (so._id.toHexString() < migrasiOid.toHexString()) {
      invMigrasi.add(inv);
      continue;
    }
    const item = hex(so.itemID)!;
    const g = invGroups.get(`${inv}|${item}`);
    if (g) g.quantity += so.quantity ?? 0;
    else invGroups.set(`${inv}|${item}`, { inv, item, quantity: so.quantity ?? 0, date: so.date });
  }

  // Invoice era migrasi: isi packing list-nya.
  const plIds = [...invMigrasi].map((i) => invoices.get(i).packingListID).filter((x) => x != null);
  const pls = new Map<string, any>();
  for await (const pl of db.collection("packing-lists").find(
    { _id: { $in: plIds } },
    { projection: { items: 1 } }
  )) {
    pls.set(pl._id.toHexString(), pl);
  }
  let invTanpaPl = 0;
  for (const invId of invMigrasi) {
    const inv = invoices.get(invId);
    const pl = inv.packingListID ? pls.get(inv.packingListID.toString()) : null;
    if (!pl) {
      invTanpaPl++;
      continue;
    }
    for (const x of pl.items ?? []) {
      const item = hex(x.itemID)!;
      const k = `${invId}|${item}`;
      // Kalau invoice yang sama juga punya stock-out buatan worker untuk barang
      // ini, yang buatan worker yang berlaku.
      if (invGroups.has(k)) continue;
      invGroups.set(k, { inv: invId, item, quantity: x.quantity ?? 0, date: inv.date });
    }
  }

  for (const g of invGroups.values()) {
    const inv = invoices.get(g.inv);
    push(demandsByItem, g.item, {
      key: dateKey(inv.date ?? g.date, inv._id, 1, g.inv),
      date: inv.date ?? g.date,
      quantity: g.quantity,
      billID: null,
      invoiceID: g.inv,
      adjustmentEventID: null,
      storeID: null,
    });
  }
  catatan.invoiceAktif = invoices.size;
  catatan.invoiceEraMigrasi = invMigrasi.size;
  catatan.invoiceTanpaPackingList = invTanpaPl;
  catatan.barisInvoice = invGroups.size;

  return {
    cutKey: "", // semua lapisan diperlakukan sebagai peristiwa
    cutLabel: "awal riwayat (penuh, urut tanggal dokumen)",
    filterR: {}, // semua stock-out diganti
    insByItem,
    demandsByItem,
    billInfo,
    catatan,
  };
}

// ======================================================= mode titik potong
async function planFromCutoff(db: any, allIns: any[]): Promise<Plan> {
  const bills = db.collection("bills");
  const stockOuts = db.collection("stock-outs");
  const cutoff = await findCutoff(bills, stockOuts);
  const cutKey = cutoff.toHexString();

  const filterR = {
    $or: [
      { billID: { $ne: null, $gte: cutoff } },
      { billID: null, _id: { $gte: cutoff } },
    ],
  };

  const kept = await sumByStockIn(stockOuts, { $nor: [filterR] });
  const insByItem = new Map<string, ReplayStockIn[]>();
  let sisaAwalMinus = 0;
  for (const s of allIns) {
    const id = s._id.toHexString();
    const start = (s.quantity ?? 0) - (kept.get(id) ?? 0);
    if (start < 0) sisaAwalMinus++;
    const l = insByItem.get(hex(s.itemID)!) ?? [];
    l.push({
      id,
      key: id,
      date: s.date instanceof Date ? s.date : s._id.getTimestamp(),
      quantity: s.quantity ?? 0,
      price: s.price ?? 0,
      residueStart: start,
    });
    insByItem.set(hex(s.itemID)!, l);
  }

  const demandsByItem = new Map<string, ReplayDemand[]>();
  const push = (item: string, d: ReplayDemand) => {
    const l = demandsByItem.get(item) ?? [];
    l.push(d);
    demandsByItem.set(item, l);
  };

  const billInfo: Plan["billInfo"] = new Map();
  let nota = 0;
  let notaMember = 0;
  for await (const b of bills.find(
    { _id: { $gte: cutoff }, isDelete: { $ne: true } },
    { projection: { date: 1, storeID: 1, memberID: 1, "items.itemID": 1, "items.quantity": 1 } }
  )) {
    const id = b._id.toHexString();
    const member = b.memberID != null;
    nota++;
    if (member) notaMember++;
    const items = (b.items ?? []).map((x: any) => ({ itemID: hex(x.itemID)!, quantity: x.quantity ?? 0 }));
    billInfo.set(id, { member, storeID: hex(b.storeID), date: b.date, items });
    for (const x of items) {
      push(x.itemID, { key: id, date: b.date, quantity: x.quantity, billID: id, invoiceID: null, adjustmentEventID: null, storeID: hex(b.storeID) });
    }
  }

  const groups = new Map<string, ReplayDemand & { item: string }>();
  for await (const so of stockOuts.find(
    { billID: null, _id: { $gte: cutoff } },
    { projection: { itemID: 1, quantity: 1, date: 1, invoiceID: 1, adjustmentEventID: 1, replayKey: 1 } }
  )) {
    const item = hex(so.itemID)!;
    const invoiceID = hex(so.invoiceID);
    const adjustmentEventID = hex(so.adjustmentEventID);
    const sumber = invoiceID ?? adjustmentEventID ?? `tanpa-sumber:${so._id.toHexString()}`;
    const gkey = `${sumber}|${item}|${so.date ? new Date(so.date).getTime() : ""}`;
    const key: string = so.replayKey ?? so._id.toHexString();
    const g = groups.get(gkey);
    if (!g) {
      groups.set(gkey, { item, key, date: so.date, quantity: so.quantity ?? 0, billID: null, invoiceID, adjustmentEventID, storeID: null });
    } else {
      g.quantity += so.quantity ?? 0;
      if (key < g.key) g.key = key;
    }
  }
  for (const g of groups.values()) {
    const { item, ...d } = g;
    push(item, d);
  }

  return {
    cutKey,
    cutLabel: `titik potong ${cutoff.getTimestamp().toISOString()}`,
    filterR,
    insByItem,
    demandsByItem,
    billInfo,
    catatan: { nota, notaMember, sisaAwalMinus },
  };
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

async function findCutoff(bills: any, stockOuts: any): Promise<OID> {
  if (CUTOFF_ARG) {
    if (/^[0-9a-f]{24}$/i.test(CUTOFF_ARG)) return new ObjectId(CUTOFF_ARG);
    const t = new Date(CUTOFF_ARG);
    if (isNaN(t.getTime())) stop(`--cutoff tidak dikenali: ${CUTOFF_ARG}`);
    return oidFromDate(t);
  }

  const sejak = oidFromDate(new Date("2024-11-01T00:00:00Z"));
  const member = await bills
    .find({ _id: { $gte: sejak }, memberID: { $ne: null }, isDelete: { $ne: true } }, { projection: { _id: 1 } })
    .sort({ _id: 1 })
    .toArray();
  if (member.length === 0) stop("tidak ada nota member sejak Nov 2024");

  const ada = new Set(
    (await stockOuts.distinct("billID", { billID: { $in: member.map((m: any) => m._id) } })).map((x: any) => x.toString())
  );
  const pertama = member.find((m: any) => !ada.has(m._id.toHexString()));
  if (!pertama) stop("semua nota member sejak Nov 2024 sudah punya stock-out");
  return pertama._id;
}

/** Replay di produksi hanya boleh saat worker mati: dua penulis = data rusak. */
async function guardWorkerStopped() {
  const { Queue } = await import("bullmq");
  const q = new Queue("queue", { connection: { host: "localhost", port: 6379 } });
  const workers = await q.getWorkersCount();
  await q.close();
  if (workers > 0) stop(`worker masih hidup (${workers}). Jalankan dulu: sudo systemctl stop cstyle-worker`);
}

main().catch((e) => {
  console.error("[replay] GAGAL:", e);
  process.exit(1);
});
