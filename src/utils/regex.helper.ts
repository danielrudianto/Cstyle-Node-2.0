/**
 * Kata kunci pencarian dari pengguna -> teks aman untuk regex MongoDB.
 *
 * LATAR BELAKANG (Des 2026, audit keamanan). 39 tempat di repositories/
 * memasukkan kata kunci mentah ke RegExp / $regex. Akibatnya:
 *   - mengetik "(" atau "[" di kotak cari -> RegExp melempar -> balasan 500;
 *   - pola tertentu (mis. "(a+)+$") membuat mesin regex berputar lama.
 *     Node berjalan satu utas, jadi SELURUH API ikut berhenti selama itu.
 *
 * Semua karakter khusus regex di-escape, jadi pencarian selalu berarti
 * "mengandung teks ini" — sama seperti yang selama ini dimaksud pengguna.
 * Panjangnya dipotong; tidak ada nama barang/pelanggan sepanjang 100 huruf.
 */
export const SEARCH_KEYWORD_MAX = 100;

export function escapeRegex(input: unknown, maxLength: number = SEARCH_KEYWORD_MAX): string {
  return String(input ?? "")
    .slice(0, maxLength)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
