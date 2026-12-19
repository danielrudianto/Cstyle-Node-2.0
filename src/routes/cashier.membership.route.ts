import { Router } from "express";
import AuthInterceptor from "../interceptors/auth.interceptor";
import {
  createMembershipSchema,
  paramMembershipCodeSchema,
} from "../schemas/membership.schema";
import { validate } from "../utils/validate.helper";
import { membershipController } from "./cashier.container";

const router = Router();

router.post(
  "/",
  AuthInterceptor.anyIntercept,
  validate(createMembershipSchema),
  membershipController.create
);

router.get(
  "/code/:membershipCode",
  AuthInterceptor.anyIntercept,
  validate(paramMembershipCodeSchema, "params"),
  membershipController.fetchByCode
);

/*
  MASIH TERBUKA, TAPI SEKARANG DIAMATI (Des 2026).

  "/cashier" dipasang di app.ts tanpa interceptor, dan route ini dulu tidak
  memasang apa pun: siapa pun bisa membaca seluruh daftar anggota, termasuk
  nomor telepon dan surel. Sama seperti /migration, diukur dulu apakah kasir
  mengirim kode toko ke sini; menolak baru kalau CASHIER_AUTH_ENFORCE=1.
*/
router.get(
  "/",
  AuthInterceptor.observe("GET /cashier/membership"),
  membershipController.fetch
);

export default router;
