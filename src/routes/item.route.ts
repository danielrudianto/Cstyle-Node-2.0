import { Router } from "express";
import ItemController from "../controllers/item.controller";
import AccessInterceptor from "../interceptors/access.interceptor";
import AuthInterceptor from "../interceptors/auth.interceptor";
import { ItemRepository } from "../repositories/item.repository";
import { MigrationRepository } from "../repositories/migration.repository";
import { StockRepository } from "../repositories/stock.repository";
import { StoreRepository } from "../repositories/store.repository";
import {
  fetchItemPriceSchema,
  paramItemSchema,
  updateItemFavoriteSchema,
  updateItemPriceSchema,
} from "../schemas/item.schema";
import { conn } from "../utils/database.helper";
import { itemImages } from "../utils/upload.helper";
import { validate } from "../utils/validate.helper";

const router = Router();

const itemController = new ItemController(
  new ItemRepository(conn),
  new MigrationRepository(conn),
  new StockRepository(conn),
  new StoreRepository(conn)
);

/* Unggahan gambar barang: lihat utils/upload.helper.ts (daftar putih jenis, batas ukuran, nama dari server). */

router.post(
  "/price",
  validate(fetchItemPriceSchema),
  itemController.fetchPrice
);

/* Sengaja tanpa pemeriksaan hak akses maupun validasi, sama seperti sebelumnya. */
router.post("/selector/v2", itemController.fetchByBranch);

/*
  URUTAN DI SINI PENTING DAN RAPUH.

  multer mengganti seluruh req.body dengan bidang multipart hasil parse, jadi
  `userID` yang ditulis AuthInterceptor di tingkat app ikut terhapus. Karena
  itu AuthInterceptor dipasang SEKALI LAGI setelah multer, supaya controller
  tetap tahu siapa pemanggilnya.

  Sebaliknya, AccessInterceptor harus berada SEBELUM multer, karena ia membaca
  req.body.userID yang saat itu masih utuh.
*/
router.post(
  "/v2",
  AccessInterceptor.administratorRequired,
  itemImages,
  AuthInterceptor.intercept,
  itemController.create
);

router.put(
  "/like",
  AccessInterceptor.administratorRequired,
  validate(updateItemFavoriteSchema),
  itemController.updateFavoriteStatus
);

router.put(
  "/price",
  AccessInterceptor.administratorRequired,
  validate(updateItemPriceSchema),
  itemController.updatePrice
);

router.put(
  "/v2",
  AccessInterceptor.administratorRequired,
  itemImages,
  itemController.update
);

/* "/v2" dan "/download" harus tetap SEBELUM "/:id". */
router.get("/v2", itemController.fetch);
router.get("/download", itemController.download);

router.get(
  "/:id",
  AccessInterceptor.administratorRequired,
  validate(paramItemSchema, "params"),
  itemController.fetchByID
);

router.delete(
  "/image/:id/:name",
  AccessInterceptor.administratorRequired,
  itemController.deleteImage
);

router.delete(
  "/:id",
  AccessInterceptor.administratorRequired,
  validate(paramItemSchema, "params"),
  itemController.deleteByID
);

export default router;
