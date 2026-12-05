/**
 * Pemeriksaan kesehatan untuk GET /health.
 *
 * Dipakai deploy otomatis (scripts/auto-deploy.sh) untuk memutuskan apakah
 * versi baru dipertahankan atau dikembalikan ke versi sebelumnya. Sebelumnya
 * deploy hanya memeriksa ADANYA jawaban HTTP di "/" (yang memang 404), jadi
 * API yang menyala tapi tidak tersambung ke MongoDB/Redis tetap dianggap sehat.
 *
 * Worker ikut diperiksa karena dialah yang menjalankan mesin FIFO. API yang
 * hidup tanpa worker terlihat normal sampai laporan HPP dibuka — justru
 * keadaan seperti itu yang harus membuat deploy gagal.
 *
 * Fungsinya murni (pemeriksa disuntikkan) supaya bisa diuji tanpa MongoDB.
 */

export type HealthCheck = () => Promise<boolean>;

export interface HealthResult {
  ok: boolean;
  checks: Record<string, "ok" | "fail" | "timeout">;
}

/** Batas waktu per pemeriksaan. Sambungan yang menggantung dihitung gagal. */
export const HEALTH_TIMEOUT_MS = 2000;

const TIMEOUT = Symbol("timeout");

async function runOne(
  check: HealthCheck,
  timeoutMs: number
): Promise<"ok" | "fail" | "timeout"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      check(),
      new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
      }),
    ]);
    if (result === TIMEOUT) return "timeout";
    return result === true ? "ok" : "fail";
  } catch {
    // Galat dari pemeriksaan TIDAK boleh ikut dikirim ke luar: endpoint ini
    // terbuka tanpa login, dan pesan galat MongoDB bisa memuat alamat server.
    return "fail";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function runHealthChecks(
  checks: Record<string, HealthCheck>,
  timeoutMs: number = HEALTH_TIMEOUT_MS
): Promise<HealthResult> {
  const names = Object.keys(checks);
  const results = await Promise.all(
    names.map((name) => runOne(checks[name], timeoutMs))
  );

  const out: HealthResult["checks"] = {};
  names.forEach((name, i) => (out[name] = results[i]));

  return { ok: results.every((r) => r === "ok"), checks: out };
}
