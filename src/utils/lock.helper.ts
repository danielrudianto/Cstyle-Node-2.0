import AsyncLock from "async-lock";

/**
 * Kunci dalam-proses untuk operasi yang tidak boleh berjalan bersamaan —
 * terutama pengurangan stok dan penyimpanan nota.
 *
 * ==================== maxExecutionTime DIBUANG ====================
 *
 * Sebelumnya berkas ini hanya berisi `{ maxExecutionTime: 2000 }`, dan pilihan
 * itu justru meniadakan gunanya kunci pada saat kunci paling dibutuhkan.
 *
 * Yang dilakukan async-lock ketika batas itu terlampaui (lib/index.js, sekitar
 * baris 141) adalah memanggil `done(locked, new Error(...))`. Dan `done`
 * dengan `locked` bernilai benar MELEPAS kuncinya lalu MENJALANKAN ANTREAN
 * BERIKUTNYA. Yang TIDAK dilakukannya: menghentikan tugas yang sedang berjalan
 * — tidak ada yang bisa membatalkannya.
 *
 * Jadi sesudah dua detik, tugas pertama masih menulis ke database sementara
 * tugas kedua sudah dipersilakan masuk. Saling-kunci itu berhenti berlaku
 * tanpa satu pun tanda, dan pemanggilnya menerima galat sehingga membalas 500.
 *
 * Dua detik jauh lebih pendek daripada kelihatannya. Satu kelompok
 * sinkronisasi berisi dua puluh nota dengan sepuluh barang menjalankan dua
 * ratus findOneAndUpdate berurutan; tanpa indeks { itemID, storeID } tiap
 * panggilan memindai koleksi penuh. Begitu MongoDB melambat — persis keadaan
 * sesudah ia baru pulih dan tumpukan sinkronisasi masuk berbarengan — batas
 * itu terlampaui pada hampir setiap permintaan sekaligus.
 *
 * Akibatnya berantai: kunci lepas, dua penyimpanan berjalan bersamaan, nomor
 * nota yang sama tertulis dua kali dan ditolak indeks unique sebagai E11000,
 * stok berkurang dua kali, klien menerima 500 lalu mengulang, dan pengulangan
 * itu menambah beban yang menyebabkan keadaannya.
 *
 * ==================== YANG DIPAKAI SEKARANG ====================
 *
 * `timeout` adalah tombol yang aman. Ia membatasi lama MENUNGGU giliran, bukan
 * lama menjalankan tugas, jadi yang gagal adalah penunggunya — saling-kunci
 * tidak pernah dilanggar. Permintaan yang menyerah membalas galat yang jujur;
 * yang tidak pernah terjadi adalah dua penulisan berjalan bersisian.
 *
 * Dua puluh detik dipilih supaya lebih longgar daripada kelompok sinkronisasi
 * terbesar yang wajar, tetapi masih lebih pendek daripada tenggat nginx —
 * sehingga yang menyerah adalah aplikasinya, dengan pesan yang bisa dibaca di
 * log, bukan gerbangnya dengan 504 yang tidak menjelaskan apa-apa.
 *
 * Konsekuensi yang perlu diketahui: tugas yang benar-benar tersangkut kini
 * memegang kuncinya sampai selesai. Itu disengaja. Tersangkut lalu terlihat
 * lebih baik daripada diam-diam berjalan ganda.
 *
 * BATASNYA: kunci ini hidup di dalam SATU proses. Selama API berjalan sebagai
 * satu layanan systemd, itu cukup. Begitu ia dijalankan lebih dari satu
 * instansi, penjagaan ini tidak berlaku lagi dan yang tersisa hanya indeks
 * unique di database.
 */
const lock = new AsyncLock({
  timeout: 20000,
});

/*
  ============== KUNCI KEMBAR DALAM SATU PERMINTAAN (Des 2026) ==============

  async-lock mengambil kunci dalam larik SATU PER SATU. Kalau larik yang sama
  memuat kunci yang sama dua kali, pengambilan kedua menunggu kunci yang sedang
  dipegang oleh... dirinya sendiri — sampai `timeout` 20 detik habis.

  Itu persis yang terjadi pada PL-CS-2026-12-0001 (7 Des): satu barang ada di
  dua baris dengan harga berbeda (2.000 dan 200 unit). mergeItems() hanya
  menggabung baris yang harganya sama, jadi kuncinya kembar, permintaan
  menunggu 20 detik, dan staf menerima galat 500 — padahal packing list,
  invoice, dan pengurangan stoknya tetap tersimpan.

  Semua pemanggil kini otomatis memakai kunci yang sudah dibuang kembarannya,
  jadi kesalahan yang sama tidak bisa muncul di controller lain (invoice,
  penerimaan barang, penyesuaian, nota) yang membentuk kuncinya per baris.
*/
const acquireAsli = lock.acquire.bind(lock);
(lock as any).acquire = (key: any, fn: any, ...rest: any[]) =>
  (acquireAsli as any)(Array.isArray(key) ? [...new Set(key)] : key, fn, ...rest);

export default lock;
