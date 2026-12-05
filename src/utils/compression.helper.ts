import compression from "compression";
import { Request, Response } from "express";

/**
 * Kompresi gzip untuk SEMUA jawaban server.
 *
 * Diminta Daniel (Des 2026): "paket yang dikirim server semua harus di
 * compress". Yang paling terasa adalah balasan sinkron kasir dan laporan —
 * larik JSON panjang yang sangat mudah dikompres (biasanya tinggal 10–20%),
 * dikirim lewat koneksi toko yang sering lemah.
 *
 * Aplikasi kasir (Dio) dan browser sudah mengirim "Accept-Encoding: gzip"
 * sendiri, jadi tidak ada yang perlu diubah di sisi klien. Klien yang tidak
 * memintanya tetap menerima jawaban biasa.
 *
 * Dipasang di aplikasi, bukan di nginx, supaya ikut ke mana pun backend ini
 * dijalankan (systemd sekarang, Docker nanti) tanpa bergantung pada config
 * server. nginx tidak mengompres ulang jawaban yang sudah ber-Content-Encoding.
 */

/** Di bawah ini kompresi tidak sebanding dengan ongkos CPU-nya. */
export const COMPRESSION_THRESHOLD_BYTES = 1024;

export const compressionMiddleware = compression({
  threshold: COMPRESSION_THRESHOLD_BYTES,
  // Level 6 (bawaan zlib): rasio hampir sama dengan level 9, jauh lebih ringan
  // untuk VM 2 vCPU.
  level: 6,
  filter: (req: Request, res: Response) => {
    // Klien boleh menolak kompresi secara eksplisit (mis. untuk debug).
    if (req.headers["x-no-compression"]) return false;
    return compression.filter(req, res);
  },
});
