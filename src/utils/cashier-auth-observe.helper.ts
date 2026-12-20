import { NextFunction, Request, Response } from "express";
import { LoggerType } from "../interfaces/logger.interface";
import LoggerHelper from "./logger.helper";

/**
 * Pengamat kredensial untuk endpoint kasir yang masih TANPA autentikasi.
 *
 * LATAR BELAKANG (Des 2026, audit keamanan bareng Daniel). Dua endpoint
 * terbuka untuk siapa pun yang bisa menjangkau server:
 *   - POST /migration           -> seluruh katalog + daftar pengguna
 *   - GET  /cashier/membership  -> seluruh member, termasuk telepon & surel
 *
 * Menutupnya langsung berisiko: kalau aplikasi kasir (Flutter) ternyata
 * TIDAK mengirim header "store" ke endpoint ini, semua kasir berhenti sinkron.
 * Kode aplikasi kasir tidak ada di tangan kita, jadi kita UKUR dulu.
 *
 * Dua mode, diatur env CASHIER_AUTH_ENFORCE:
 *   - kosong / bukan "1" (bawaan) -> MENGAMATI saja. Permintaan tetap lolos;
 *     tiap jam ditulis ringkasan berapa yang datang dengan token, kode toko,
 *     atau tanpa apa-apa. Permintaan tanpa kredensial dicatat satu per satu
 *     (maks 20 per jam) beserta IP dan user-agent.
 *   - "1" -> permintaan tanpa kredensial yang sah ditolak 401, sama seperti
 *     AuthInterceptor.
 *
 * Kapan boleh dinyalakan: kalau setelah beberapa hari ringkasan menunjukkan
 * none=0 padahal kasir tetap sinkron (store>0). Kalau none>0 dan user-agent-nya
 * aplikasi kasir (Dart), berarti kasir memang tidak mengirim kode toko ->
 * tunggu rilis kasir yang mengirimnya.
 *
 * Membaca:  journalctl -t cstyle-api --since "-2 days" | grep "Auth-observe"
 */

export type CallerKind = "token" | "store" | "none";

export interface CallerChecks {
  /** true kalau JWT sah (tanda tangan & belum kedaluwarsa). */
  verifyToken(token: string): boolean;
  /** true kalau kode toko (format UUID) milik toko aktif. */
  storeExists(storeUID: string): Promise<boolean>;
}

/** Kode toko di kasir disimpan tanpa tanda hubung (32 karakter); DB memakai UUID. */
export function formatStoreUID(raw: string): string {
  return [
    raw.substring(0, 8),
    raw.substring(8, 12),
    raw.substring(12, 16),
    raw.substring(16, 20),
    raw.substring(20, 32),
  ].join("-");
}

function header(req: Request, name: string): string {
  const v = req.headers[name];
  if (v == undefined || v == null) return "";
  return (Array.isArray(v) ? v[0] : v).toString().trim();
}

/** Sama urutannya dengan AuthInterceptor.anyIntercept: token dulu, lalu kode toko. */
export async function identifyCaller(req: Request, checks: CallerChecks): Promise<CallerKind> {
  const auth = header(req, "authorization");
  if (auth) {
    const parts = auth.split(" ");
    if (parts.length === 2 && checks.verifyToken(parts[1])) return "token";
    // Token ada tapi rusak/kedaluwarsa: anyIntercept menolak, jadi di sini "none".
    return "none";
  }

  const store = header(req, "store");
  if (!store) return "none";
  try {
    return (await checks.storeExists(formatStoreUID(store))) ? "store" : "none";
  } catch {
    // Database sedang bermasalah: jangan sampai pengamat ini yang memutus kasir.
    return "none";
  }
}

/*
  X-Real-IP lebih dulu: nginx mengisinya dengan $remote_addr (alamat yang
  benar-benar tersambung). Elemen pertama X-Forwarded-For bisa dikarang
  klien, karena nginx hanya MENAMBAHKAN alamatnya di belakang.
*/
export function callerIp(req: Request): string {
  const real = header(req, "x-real-ip");
  if (real) return real;
  const fwd = header(req, "x-forwarded-for");
  if (fwd) return fwd.split(",").pop()!.trim();
  return req.socket?.remoteAddress || "?";
}

export const NONE_LOG_LIMIT_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;

export interface ObserveOptions {
  enforce?: () => boolean;
  log?: (type: LoggerType, message: string) => void;
  now?: () => number;
}

const defaultLog = (type: LoggerType, message: string) =>
  new LoggerHelper({ type, message, tag: "Auth-observe" }).log();

export function observeCashierAuth(label: string, checks: CallerChecks, opts: ObserveOptions = {}) {
  const enforce = opts.enforce ?? (() => process.env.CASHIER_AUTH_ENFORCE === "1");
  const log = opts.log ?? defaultLog;
  const now = opts.now ?? Date.now;

  let windowStart = now();
  let counts = { token: 0, store: 0, none: 0 };
  let noneLogged = 0;

  const rollWindow = () => {
    if (now() - windowStart < HOUR_MS) return;
    const total = counts.token + counts.store + counts.none;
    if (total > 0) {
      log(
        counts.none > 0 ? LoggerType.warning : LoggerType.info,
        `Auth-observe ${label} 1 jam: token=${counts.token} store=${counts.store} none=${counts.none}` +
          (enforce() ? " (enforce)" : " (amati)")
      );
    }
    windowStart = now();
    counts = { token: 0, store: 0, none: 0 };
    noneLogged = 0;
  };

  const middleware = async (req: Request, res: Response, next: NextFunction) => {
    rollWindow();
    const kind = await identifyCaller(req, checks);
    counts[kind]++;

    if (kind !== "none") return next();

    if (noneLogged < NONE_LOG_LIMIT_PER_HOUR) {
      noneLogged++;
      log(
        LoggerType.warning,
        `Auth-observe ${label} tanpa kredensial ip=${callerIp(req)} ua="${header(req, "user-agent").slice(0, 80)}"`
      );
    }

    if (enforce()) return res.status(401).send("Token unrecognized.");
    return next();
  };

  /** Untuk tes: paksa tulis ringkasan. */
  (middleware as any).flush = () => {
    windowStart = -Infinity;
    rollWindow();
  };

  return middleware;
}
