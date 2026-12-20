import { randomUUID } from "crypto";
import { NextFunction, Request, Response } from "express";
import multer from "multer";

/**
 * Unggahan gambar barang.
 *
 * LATAR BELAKANG (Des 2026, audit keamanan). Kode lama:
 *   - memakai `file.originalname` (nama kiriman klien) apa adanya sebagai
 *     nama berkas -> nama "../../x" menulis di luar folder upload;
 *   - tanpa saringan jenis -> .html / .svg ikut tersimpan dan dilayani
 *     server dari /upload;
 *   - tanpa batas ukuran.
 *
 * Sekarang: hanya JPG/PNG/WEBP, maks 10 MB per berkas, maks 8 berkas, dan
 * nama berkas dibuat server (UUID + ekstensi dari daftar putih). Karena
 * ekstensinya selalu .jpg/.png/.webp, express.static melayaninya sebagai
 * gambar walau isinya dipalsukan — tidak bisa dijalankan sebagai halaman.
 *
 * Efek samping yang disengaja: galat lama "File already exists" (dua barang
 * dengan nama foto sama) hilang, karena nama berkas selalu unik.
 */

export const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 8;
export const UPLOAD_DIR = "upload";

export const IMAGE_TYPE_ERROR = "Only JPG, PNG or WEBP images are allowed";
export const IMAGE_SIZE_ERROR = "Image is too large (max 10 MB)";
export const IMAGE_COUNT_ERROR = "Too many images (max 8)";

/** Nama berkas buatan server; null kalau jenisnya tidak diizinkan. */
export function imageFileName(mimetype: string, id: () => string = randomUUID): string | null {
  const ext = IMAGE_TYPES[mimetype];
  return ext ? `${id()}.${ext}` : null;
}

export function imageFileFilter(
  _req: Request,
  file: { mimetype: string },
  cb: (error: Error | null, accept?: boolean) => void
) {
  if (IMAGE_TYPES[file.mimetype]) return cb(null, true);
  return cb(new Error(IMAGE_TYPE_ERROR));
}

/** Pesan galat multer -> teks yang bisa ditampilkan aplikasi kantor. */
export function uploadErrorMessage(err: any): string {
  if (err?.code === "LIMIT_FILE_SIZE") return IMAGE_SIZE_ERROR;
  if (err?.code === "LIMIT_FILE_COUNT" || err?.code === "LIMIT_UNEXPECTED_FILE") return IMAGE_COUNT_ERROR;
  return err?.message || IMAGE_TYPE_ERROR;
}

const itemImageUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, file, cb) => {
      const name = imageFileName(file.mimetype);
      if (!name) return cb(new Error(IMAGE_TYPE_ERROR), "");
      cb(null, name);
    },
  }),
  fileFilter: imageFileFilter,
  limits: { fileSize: MAX_IMAGE_BYTES, files: MAX_IMAGES },
});

/**
 * Menerima bidang "images" lalu mengisi req.body.images dengan path relatif
 * ("upload/<nama>") — bentuk yang sama dengan yang selama ini disimpan.
 * Galat unggahan dibalas 400, bukan 500.
 */
export function itemImages(req: Request, res: Response, next: NextFunction) {
  itemImageUpload.array("images", MAX_IMAGES)(req, res, (err: any) => {
    if (err) return res.status(400).send(uploadErrorMessage(err));
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    req.body.images = files.map((f) => `${UPLOAD_DIR}/${f.filename}`);
    next();
  });
}

/**
 * Nama berkas dari alamat permintaan (DELETE /item/image/:id/:name) aman
 * dipakai di dalam folder upload: tanpa pemisah folder, tanpa "..", tanpa
 * karakter kendali. Express men-decode %2F menjadi "/", jadi pemeriksaan
 * ini wajib walau ":name" kelihatannya satu segmen.
 */
export function isSafeFileName(name: unknown): boolean {
  if (typeof name !== "string") return false;
  if (name === "" || name.length > 255) return false;
  if (name === "." || name === ".." || name.includes("..")) return false;
  return !/[\/\\\x00-\x1f]/.test(name);
}
