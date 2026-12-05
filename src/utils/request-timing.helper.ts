import { NextFunction, Request, Response } from "express";
import { LoggerType } from "../interfaces/logger.interface";
import LoggerHelper from "./logger.helper";

/**
 * Mencatat permintaan yang lambat.
 *
 * Diminta Daniel (Des 2026): app "kadang suka busuk", tapi tidak ada data
 * endpoint mana yang lambat — semua masih tebakan. Pencatat ini memberi
 * datanya tanpa beban berarti: hanya permintaan di atas ambang yang ditulis,
 * satu baris per permintaan, ke journald seperti log lain.
 *
 * Yang dicatat rute POLA-nya (mis. /report/sales), bukan URL lengkap —
 * query string bisa memuat data pelanggan.
 *
 * Membaca:  journalctl -u cstyle-api --since today | grep "Slow request"
 */

/** Di atas ini dicatat. */
export const SLOW_REQUEST_MS = 1000;

export function routeLabel(req: Request): string {
  // req.route hanya terisi setelah router mencocokkan; baseUrl + route.path
  // memberi pola tanpa id dan tanpa query string.
  const pattern = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.baseUrl || req.path;
  return `${req.method} ${pattern || "/"}`;
}

export function requestTiming(threshold: number = SLOW_REQUEST_MS) {
  return (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();

    res.on("finish", () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      if (ms < threshold) return;

      new LoggerHelper({
        type: LoggerType.warning,
        message: `Slow request ${routeLabel(req)} ${res.statusCode} ${Math.round(ms)}ms`,
        tag: "Timing",
      }).log();
    });

    next();
  };
}
