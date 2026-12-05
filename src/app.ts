import express from "express";
import path, { join } from "path";

import AuthRoutes from "./routes/auth.route";
import ItemRoutes from "./routes/item.route";
import ItemTypeRoutes from "./routes/item-type.route";
import ItemBrandRoutes from "./routes/item-brand.route";
import CustomerRoutes from "./routes/customer.route";
import SupplierRoutes from "./routes/supplier.route";
import StoreRoutes from "./routes/store.route";
import UserRoutes from "./routes/user.route";
import MembershipRoutes from "./routes/membership.route";

import AdjustmentEventRoutes from "./routes/adjustment.route";
import PackingListRoutes from "./routes/packing-list.route";
import QuotationRoutes from "./routes/quotation.route";
import DeliverySlipRoutes from "./routes/delivery-slip.route";
import GoodReceiptRoutes from "./routes/good-receipt.route";
import StockRequestRoutes from "./routes/stock-request.route";
import ItemStockRoutes from "./routes/item-stock.route";
import BillRoutes from "./routes/bill.route";
import InvoiceRoutes from "./routes/invoice.route";

import CashierRoutes from "./routes/cashier.route";
import MigrationRoutes from "./routes/migration.route";

import StatusRoutes from "./routes/status.route";
import ReportRoutes from "./routes/report.route";

import AuthInterceptor from "./interceptors/auth.interceptor";
import helmet from "helmet";
import { createClient } from "redis";
import LoggerHelper from "./utils/logger.helper";
import { LoggerType } from "./interfaces/logger.interface";

import cors from "cors";
import { conn } from "./utils/database.helper";
import { queue } from "./utils/queue.helper";
import { runHealthChecks } from "./utils/health.helper";
import { compressionMiddleware } from "./utils/compression.helper";
import { requestTiming } from "./utils/request-timing.helper";

export const app = express();

export const redisClient = createClient();

/*
  localhost:4200 (ng serve) hanya diizinkan di luar produksi. Di produksi,
  halaman apa pun yang dibuka dari localhost di komputer staf bisa memanggil
  API ini memakai token yang tersimpan di browser.
*/
const allowedOrigins =
  process.env.NODE_ENV === "production"
    ? ["https://app.cstyle.cloud"]
    : ["http://localhost:4200", "https://app.cstyle.cloud"];

const options: cors.CorsOptions = {
  origin: allowedOrigins,
};

// Paling depan, supaya SEMUA jawaban (termasuk galat dan /health) ikut gzip.
app.use(compressionMiddleware);

// Catat permintaan di atas 1 detik — supaya "kadang lambat" punya data.
app.use(requestTiming());

app.use(cors(options));

app.use("/upload", express.static(path.join(__dirname, "upload")));

/*
  Batas ukuran body JSON.

  Dulu ada DUA parser berurutan: 1 MB lalu 50 MB. Yang pertama selalu menang,
  jadi batas sebenarnya 1 MB untuk SEMUA rute, dan baris 50 MB tidak pernah
  berlaku. Akibatnya kiriman sinkron kasir yang menumpuk setelah toko offline
  seharian (ratusan nota) bisa melewati 1 MB, ditolak 413, dan dikirim ulang
  tiap 30 detik tanpa pernah masuk.

  Sekarang: rute kasir boleh sampai 20 MB, sisanya tetap 1 MB. body-parser
  melewati body yang sudah diurai, jadi parser kasir harus dipasang lebih dulu.
*/
app.use("/cashier", express.json({ limit: "20mb" }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(helmet());

app.use(express.static(join(__dirname, "upload")));

/*
  Tanpa login, sengaja: dipanggil deploy otomatis dari server sendiri dan dari
  pemantau luar. Isinya hanya status ok/fail per komponen — tidak ada data,
  versi paket, atau pesan galat.
*/
app.get("/health", async (_req, res) => {
  const result = await runHealthChecks({
    mongo: async () => {
      if (conn.readyState !== 1 || !conn.db) return false;
      await conn.db.admin().ping();
      return true;
    },
    redis: async () => redisClient.isReady && (await redisClient.ping()) === "PONG",
    // Worker terdaftar sebagai klien BullMQ pada antrean "queue".
    worker: async () => (await queue.getWorkersCount()) > 0,
  });

  res.setHeader("Cache-Control", "no-store");
  return res.status(result.ok ? 200 : 503).send(result);
});

app.use("/auth", AuthRoutes);
app.use("/item", AuthInterceptor.intercept, ItemRoutes);
app.use("/itemType", AuthInterceptor.intercept, ItemTypeRoutes);
app.use("/itemBrand", AuthInterceptor.intercept, ItemBrandRoutes);
app.use("/customer", AuthInterceptor.intercept, CustomerRoutes);
app.use("/supplier", AuthInterceptor.intercept, SupplierRoutes);
app.use("/user", AuthInterceptor.intercept, UserRoutes);
app.use("/store", AuthInterceptor.intercept, StoreRoutes);
app.use("/membership", AuthInterceptor.intercept, MembershipRoutes);
app.use("/item-stock", AuthInterceptor.anyIntercept, ItemStockRoutes);

app.use("/quotation", AuthInterceptor.intercept, QuotationRoutes);
app.use("/packing-list", AuthInterceptor.intercept, PackingListRoutes);
app.use("/delivery-slip", AuthInterceptor.intercept, DeliverySlipRoutes);
app.use("/good-receipt", AuthInterceptor.intercept, GoodReceiptRoutes);
app.use("/stock-transfer", AuthInterceptor.intercept, StockRequestRoutes);
app.use("/invoice", AuthInterceptor.intercept, InvoiceRoutes);
app.use("/bill", AuthInterceptor.intercept, BillRoutes);

app.use("/adjustment", AuthInterceptor.intercept, AdjustmentEventRoutes);
app.use("/cashier", CashierRoutes);
app.use("/migration", MigrationRoutes);

app.use("/status", AuthInterceptor.intercept, StatusRoutes);
app.use("/report", AuthInterceptor.intercept, ReportRoutes);

redisClient.on("error", (error) => {
  new LoggerHelper({
    type: LoggerType.error,
    message: error,
    tag: "Redis",
  }).log();
});
