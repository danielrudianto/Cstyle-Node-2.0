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

    Buang member kembar di kelompok B1 (keputusan Daniel, 19 Des 2026:
    "hapus aja"). Pertama lihat rencananya — TIDAK ada yang dihapus:

      mongosh Cstyle --quiet --eval "var HAPUS_KEMBAR = true" --file scripts/member-codes.js | grep -E "^(SIMPAN|HAPUS|LEWATI|Rencana)"

    Kalau rencananya sudah benar, hapus sungguhan (backup dulu!):

      mongosh Cstyle --quiet --eval "var HAPUS_KEMBAR = true; var YAKIN = true" --file scripts/member-codes.js | grep -E "^(DIHAPUS|BATAL|Selesai)"

    Aturan per kode kembar:
      - Yang DISIMPAN: member yang punya nota. Kalau tidak ada yang punya
        nota: poin terbanyak, lalu yang kodenya sudah rapi (huruf besar,
        tanpa spasi), lalu yang terdaftar paling akhir.
      - Yang DIHAPUS: sisanya, HANYA kalau nota = 0 dan poin = 0.
      - Kode yang notanya tersebar di 2 member atau lebih, atau duplikatnya
        punya poin, DILEWATI dan dicetak — itu harus dilihat manusia.
    Nota tidak terpengaruh: yang dihapus hanya member tanpa nota satu pun,
    dan jumlah notanya diperiksa ulang tepat sebelum menghapus.
    Setelah itu jalankan mode TERAPKAN sekali lagi: member yang tersisa
    dengan kode huruf kecil jadi masuk kelompok A dan ikut dirapikan.

    Rapikan kelompok B2 (kode dengan tambahan teks). Lihat rencana dulu:

      mongosh Cstyle --quiet --eval "var RAPIKAN_TEKS = true" --file scripts/member-codes.js | grep -E "^(UBAH|TUKAR|MANUAL|Rencana B2)"

    lalu terapkan:

      mongosh Cstyle --quiet --eval "var RAPIKAN_TEKS = true; var YAKIN = true" --file scripts/member-codes.js | grep -E "^(DIUBAH|BATAL|Selesai B2)"

    Aturannya:
      - "R 1138" -> "R1138", "R1152 NEW" / "R1806 ( BARU )" / "R985 (RENEWAL)"
        / "R1151 ANTHONY" -> kode depannya saja.
      - Kode dan nama tertukar ("MEILDY YUDHIANTO" / nama "R1134 NEW") ->
        ditukar balik.
      - MANUAL (tidak disentuh): dua kode dalam satu ("K1099 / S202"),
        tanpa kode sama sekali, atau kode hasilnya sudah dipakai member lain.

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

/* ------------------------------------------------------------------ */
/* Buang member kembar (kelompok B1).                                  */
/* ------------------------------------------------------------------ */

const hapusKembar = typeof HAPUS_KEMBAR !== "undefined" && HAPUS_KEMBAR === true;
const yakin = typeof YAKIN !== "undefined" && YAKIN === true;

if (hapusKembar) {
  const nNota = (m) => (statNota[m._id.toString()] ? statNota[m._id.toString()].n : 0);
  const waktu = (m) => (m.createdAt ? new Date(m.createdAt).getTime() : 0);
  const rencana = [];
  let dilewati = 0;

  tabrakan
    .sort((a, b) => (a.kode < b.kode ? -1 : 1))
    .forEach((g) => {
      const berNota = g.isi.filter((m) => nNota(m) > 0);
      if (berNota.length > 1) {
        dilewati++;
        print("LEWATI " + g.kode + "  nota tersebar di " + berNota.length + " member  [" + g.pola + "]");
        return;
      }

      let simpan;
      if (berNota.length === 1) {
        simpan = berNota[0];
      } else {
        simpan = g.isi.slice().sort((a, b) => {
          if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
          const rapiA = a.code === g.kode ? 1 : 0;
          const rapiB = b.code === g.kode ? 1 : 0;
          if (rapiA !== rapiB) return rapiB - rapiA;
          return waktu(b) - waktu(a);
        })[0];
      }

      const sisanya = g.isi.filter((m) => m !== simpan);
      const berPoin = sisanya.filter((m) => (m.points || 0) > 0);
      if (berPoin.length > 0) {
        dilewati++;
        print("LEWATI " + g.kode + "  duplikat punya poin  [" + g.pola + "]");
        return;
      }

      print("SIMPAN " + simpan._id + '  "' + simpan.code + '"  ' + JSON.stringify(simpan.name || "") + "  nota=" + nNota(simpan) + "  [" + g.pola + "]");
      sisanya.forEach((m) => {
        print("HAPUS  " + m._id + '  "' + m.code + '"  ' + JSON.stringify(m.name || "") + "  telp=" + (m.phoneNumber || "-"));
        rencana.push(m);
      });
    });

  print("");
  print("Rencana: hapus " + rencana.length + " member dari " + (tabrakan.length - dilewati) + " kode kembar; " + dilewati + " kode dilewati.");

  if (!yakin) {
    print("Belum ada yang dihapus. Tambahkan  var YAKIN = true  untuk menjalankan.");
  } else {
    let n = 0;
    rencana.forEach((m) => {
      /* Periksa ulang: kalau sejak dibaca tadi ada nota masuk atas member ini, jangan dihapus. */
      const notaKini = db.bills.countDocuments({ memberID: m._id });
      if (notaKini > 0) {
        print("BATAL  " + m._id + "  ternyata punya " + notaKini + " nota");
        return;
      }
      const r = db.memberships.deleteOne({ _id: m._id, code: m.code, points: { $in: [0, null] } });
      if (r.deletedCount === 1) {
        n++;
        print('DIHAPUS ' + m._id + '  "' + m.code + '"  ' + JSON.stringify(m.name || ""));
      } else {
        print("BATAL  " + m._id + "  sudah berubah sejak dibaca");
      }
    });
    print("");
    print("Selesai: " + n + " member kembar dihapus.");
  }
  print("");
}

/* ------------------------------------------------------------------ */
/* Rapikan kelompok B2.                                                */
/* ------------------------------------------------------------------ */

const rapikanTeks = typeof RAPIKAN_TEKS !== "undefined" && RAPIKAN_TEKS === true;

if (rapikanTeks) {
  /* Huruf seri 1-2 + angka, boleh dipisah spasi, sisanya teks bebas. */
  const POLA = /^([A-Z]{1,2})\s*(\d{1,5})(?:[\s(].*)?$/;
  const ambilKode = (teks) => {
    const t = rapikan(teks);
    if (t.indexOf("/") >= 0) return null;
    const m = t.match(POLA);
    return m ? m[1] + m[2] : null;
  };

  const rencanaB2 = [];
  const dipakai = {};
  Object.keys(grup).forEach((k) => (dipakai[k] = true));

  kotor.forEach((g) => {
    const m = g.isi[0];
    let baru = ambilKode(m.code);
    let namaBaru = null;

    if (!baru && !/\d/.test(m.code)) {
      /* Kode tanpa angka sama sekali: mungkin tertukar dengan nama. */
      const dariNama = ambilKode(m.name);
      if (dariNama) {
        baru = dariNama;
        namaBaru = String(m.code).trim();
      }
    }

    if (!baru) {
      print('MANUAL ' + m._id + '  "' + m.code + '"  ' + JSON.stringify(m.name || "") + "  (tidak bisa dibaca otomatis)");
      return;
    }
    if (dipakai[baru]) {
      print('MANUAL ' + m._id + '  "' + m.code + '" -> "' + baru + '" sudah dipakai member lain  ' + JSON.stringify(m.name || ""));
      return;
    }
    dipakai[baru] = true;
    rencanaB2.push({ m: m, baru: baru, namaBaru: namaBaru });
    if (namaBaru) {
      print('TUKAR  ' + m._id + '  kode "' + m.code + '" -> "' + baru + '",  nama ' + JSON.stringify(m.name || "") + " -> " + JSON.stringify(namaBaru));
    } else {
      print('UBAH   ' + m._id + '  "' + m.code + '" -> "' + baru + '"  ' + JSON.stringify(m.name || ""));
    }
  });

  print("");
  print("Rencana B2: rapikan " + rencanaB2.length + " dari " + kotor.length + "; sisanya MANUAL.");

  if (!yakin) {
    print("Belum ada yang diubah. Tambahkan  var YAKIN = true  untuk menjalankan.");
  } else {
    let n = 0;
    rencanaB2.forEach((x) => {
      const set = { code: x.baru };
      if (x.namaBaru) set.name = x.namaBaru;
      const r = db.memberships.updateOne({ _id: x.m._id, code: x.m.code }, { $set: set });
      if (r.modifiedCount === 1) {
        n++;
        print('DIUBAH ' + x.m._id + '  "' + x.m.code + '" -> "' + x.baru + '"' + (x.namaBaru ? "  nama -> " + JSON.stringify(x.namaBaru) : ""));
      } else {
        print("BATAL  " + x.m._id + "  sudah berubah sejak dibaca");
      }
    });
    print("");
    print("Selesai B2: " + n + " kode dirapikan.");
  }
  print("");
}
