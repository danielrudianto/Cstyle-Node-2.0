/*
  Merapikan kode member yang tidak seragam.

  LATAR BELAKANG (Des 2026). Nota Seminyak tersangkut karena kasir mengirim
  "S1037" sementara server menyimpan "s1037". Kode lain juga berantakan:
  huruf kecil, spasi di ujung, tambahan " new" / "( BARU )", dan kode yang
  sama dipakai lebih dari satu orang (R1152 x3, R1120 x3, U1422/u1422, ...).
  Server sudah toleran (utils/member-match.helper.ts), tapi datanya sendiri
  perlu dirapikan supaya kasir dan kantor melihat kode yang sama.

  SKRIP INI MEMBAGI JADI DUA KELOMPOK:

    A. AMAN DIRAPIKAN OTOMATIS — bedanya hanya huruf besar/kecil atau spasi,
       hasilnya kode bersih (huruf/angka/tanda hubung saja), dan TIDAK
       bertabrakan dengan member lain. Contoh: "s1037" -> "S1037".

    B. PERLU KEPUTUSAN MANUSIA — tidak disentuh skrip ini:
       - kode yang sama (setelah dirapikan) dipakai lebih dari satu member
       - kode dengan tambahan teks (" NEW", "( BARU )", dsb.)
       Untuk tiap member ditampilkan nama, telepon, tanggal daftar, jumlah
       nota, dan nota terakhir — bahan untuk memutuskan mana yang asli.

  MODE.

    Bawaan: HANYA MEMBACA. Tidak ada yang diubah.

      mongosh Cstyle --quiet --file scripts/member-codes.js

    Terapkan kelompok A (kelompok B tetap tidak disentuh). Backup dulu.
    Tiap perubahan dicetak (id, kode lama -> baru) sebagai jejak audit:

      mongosh Cstyle --quiet --eval "var TERAPKAN = true" --file scripts/member-codes.js

  AMAN DIULANG: setelah diterapkan, kelompok A kosong pada jalan berikutnya.
  Aman saat aplikasi hidup: hanya field `code` yang diubah, satu dokumen sekali.
*/

const terapkan = typeof TERAPKAN !== "undefined" && TERAPKAN === true;
const rapikan = (c) => String(c == null ? "" : c).trim().toUpperCase();
const BERSIH = /^[A-Z0-9-]+$/;

const members = db.memberships
  .find({}, { code: 1, name: 1, phoneNumber: 1, createdAt: 1, storeID: 1, points: 1 })
  .toArray();

/* Kelompokkan per kode yang sudah dirapikan. */
const grup = {};
members.forEach((m) => {
  const k = rapikan(m.code);
  (grup[k] = grup[k] || []).push(m);
});

const amanA = [];
const tabrakan = [];
const kotor = [];

Object.keys(grup).forEach((k) => {
  const isi = grup[k];
  if (isi.length > 1) {
    tabrakan.push({ kode: k, isi: isi });
    return;
  }
  const m = isi[0];
  if (!BERSIH.test(k)) {
    kotor.push({ kode: k, isi: isi });
    return;
  }
  if (m.code !== k) amanA.push({ m: m, baru: k });
});

/* Jumlah nota per member untuk kelompok B. */
const idB = [];
tabrakan.concat(kotor).forEach((g) => g.isi.forEach((m) => idB.push(m._id)));
const statNota = {};
if (idB.length > 0) {
  db.bills
    .aggregate([
      { $match: { memberID: { $in: idB }, isDelete: { $ne: true } } },
      { $group: { _id: "$memberID", n: { $sum: 1 }, terakhir: { $max: "$date" } } },
    ])
    .forEach((s) => (statNota[s._id.toString()] = s));
}

const tgl = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "-");
const baris = (m) => {
  const s = statNota[m._id.toString()];
  return (
    "    " +
    m._id +
    '  kode="' + m.code + '"' +
    "  nama=" + JSON.stringify(m.name || "") +
    "  telp=" + (m.phoneNumber || "-") +
    "  daftar=" + tgl(m.createdAt) +
    "  poin=" + (m.points || 0) +
    "  nota=" + (s ? s.n : 0) +
    "  terakhir=" + (s ? tgl(s.terakhir) : "-")
  );
};

print("");
print("Total member: " + members.length);
print("");
print("=== A. AMAN DIRAPIKAN OTOMATIS: " + amanA.length + " ===");
amanA.forEach((x) => print('    ' + x.m._id + '  "' + x.m.code + '" -> "' + x.baru + '"'));

/*
  Pola kelompok B1, supaya 300-an kode tidak perlu dibaca satu per satu:
    ORANG SAMA  — semua member di kode itu punya telepon sama (9 digit
                  terakhir) atau nama sama (tak peka huruf). Biasanya kasir
                  mendaftarkan ulang orang yang sama.
    ORANG BEDA  — kode yang sama diberikan ke orang lain.
  Dipecah lagi menurut berapa member yang punya nota.
*/
const telp = (t) => String(t || "").replace(/\D/g, "").slice(-9);
const nama = (n) => String(n || "").trim().toUpperCase().replace(/\s+/g, " ");
const punyaNota = (m) => !!statNota[m._id.toString()];
const pola = (g) => {
  const t0 = telp(g.isi[0].phoneNumber);
  const n0 = nama(g.isi[0].name);
  const samaTelp = t0.length >= 7 && g.isi.every((m) => telp(m.phoneNumber) === t0);
  const samaNama = n0 !== "" && g.isi.every((m) => nama(m.name) === n0);
  const nNota = g.isi.filter(punyaNota).length;
  return (samaTelp || samaNama ? "ORANG SAMA" : "ORANG BEDA") +
    (nNota === 0 ? ", tanpa nota" : nNota === 1 ? ", nota di 1 member" : ", nota di " + nNota + " member");
};

const ringkas = {};
tabrakan.forEach((g) => {
  g.pola = pola(g);
  ringkas[g.pola] = (ringkas[g.pola] || 0) + 1;
});

print("");
print("=== B1. KODE DIPAKAI LEBIH DARI SATU MEMBER: " + tabrakan.length + " kode ===");
print("  Ringkasan pola:");
Object.keys(ringkas).sort().forEach((k) => print("    " + k + ": " + ringkas[k]));
print("");
tabrakan
  .sort((a, b) => (a.pola + a.kode < b.pola + b.kode ? -1 : 1))
  .forEach((g) => {
    print("  " + g.kode + "  (" + g.isi.length + " member)  [" + g.pola + "]");
    g.isi.forEach((m) => print(baris(m)));
  });

print("");
print("=== B2. KODE DENGAN TAMBAHAN TEKS: " + kotor.length + " ===");
kotor.forEach((g) => g.isi.forEach((m) => print(baris(m))));

print("");
if (!terapkan) {
  print("Mode BACA SAJA. Tidak ada yang diubah.");
  print('Untuk merapikan kelompok A: mongosh Cstyle --quiet --eval "var TERAPKAN = true" --file scripts/member-codes.js');
} else {
  let n = 0;
  amanA.forEach((x) => {
    const lama = x.m.code;
    /* Syarat kode lama ikut di filter: kalau ada yang mengubahnya barusan, lewati. */
    const r = db.memberships.updateOne({ _id: x.m._id, code: lama }, { $set: { code: x.baru } });
    if (r.modifiedCount === 1) {
      n++;
      print('DIUBAH ' + x.m._id + '  "' + lama + '" -> "' + x.baru + '"');
    } else {
      print('DILEWATI ' + x.m._id + ' (sudah berubah sejak dibaca)');
    }
  });
  print("");
  print("Selesai: " + n + " kode dirapikan. Kelompok B tidak disentuh.");
}
print("");
