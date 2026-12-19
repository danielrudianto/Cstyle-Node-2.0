import { Router } from "express";
import MigrationController from "../controllers/migration.controller";
import AuthInterceptor from "../interceptors/auth.interceptor";
import { ItemRepository } from "../repositories/item.repository";
import { MigrationRepository } from "../repositories/migration.repository";
import { UserRepository } from "../repositories/user.repository";
import { conn } from "../utils/database.helper";

const router = Router();

const migrationController = new MigrationController(
  new UserRepository(conn),
  new ItemRepository(conn),
  new MigrationRepository(conn)
);

/*
  MASIH TERBUKA, TAPI SEKARANG DIAMATI (Des 2026).

  Endpoint ini mengembalikan seluruh katalog produk dan daftar pengguna
  (nama, kode pegawai, id) kepada siapa pun yang mengirim
  last_migration_version = 0. Menutupnya langsung berisiko memutus kasir
  kalau aplikasinya tidak mengirim header "store" ke sini — jadi diukur dulu
  dengan AuthInterceptor.observe(). Setelah datanya jelas, nyalakan
  CASHIER_AUTH_ENFORCE=1 di .env. Lihat utils/cashier-auth-observe.helper.ts.
*/
router.post("/", AuthInterceptor.observe("POST /migration"), migrationController.sync);

export default router;
