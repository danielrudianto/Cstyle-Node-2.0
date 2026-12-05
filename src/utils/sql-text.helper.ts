/**
 * Teks aman untuk literal SQLite di perintah sinkron kasir (/migration).
 *
 * SEMUA tanda kutip tunggal digandakan. Kode lama memakai
 * .replace("'", "''") — tanpa penanda global, jadi hanya kutip PERTAMA yang
 * di-escape — dan barcode, kode pegawai, serta nama pengguna tidak di-escape
 * sama sekali. Nama produk seperti "Men's Kid's Pack" cukup untuk merusak
 * perintah yang dijalankan di SQLite perangkat kasir.
 */
export function sqlText(value: unknown): string {
  return value == null ? "" : String(value).replace(/'/g, "''");
}
