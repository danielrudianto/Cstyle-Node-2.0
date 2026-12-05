/**
 * Mencocokkan kode member dari kasir dengan member di server.
 *
 * LATAR BELAKANG (Des 2026). Nota B-CS-2026-12-334081401305 di Seminyak
 * tersangkut dan dikirim ulang tiap 30 detik karena kasir mengirim "S1037"
 * sementara server menyimpan "s1037". Pemeriksaan data menemukan 70 kode
 * lain yang tidak seragam (huruf kecil, spasi di ujung, tambahan " new" /
 * "( BARU )") — dan juga kode yang sama dipakai lebih dari satu member.
 *
 * Aturannya, berurutan:
 *   1. Ada yang SAMA PERSIS  -> pakai yang pertama. Ini perilaku lama dan
 *      sengaja tidak diubah: kode kembar persis sudah ada sejak dulu, dan
 *      mengubahnya membuat nota-nota yang selama ini masuk mendadak tertolak.
 *   2. Tidak ada yang persis, tapi TEPAT SATU yang sama setelah huruf besar
 *      + buang spasi ujung -> pakai itu.
 *   3. Lebih dari satu kandidat setelah dinormalkan, atau tidak ada sama
 *      sekali -> tidak dicocokkan (nota tetap dilewati dan dicatat). Menebak
 *      di sini bisa membuat belanja tercatat atas nama orang lain.
 */

export function normalizeMemberCode(code: unknown): string {
  return String(code ?? "").trim().toUpperCase();
}

export function pickMember<T extends { code: string }>(
  code: string | null | undefined,
  members: T[]
): T | null {
  if (code == null) return null;

  const exact = members.find((m) => m.code === code);
  if (exact) return exact;

  const target = normalizeMemberCode(code);
  if (!target) return null;
  const candidates = members.filter((m) => normalizeMemberCode(m.code) === target);
  return candidates.length === 1 ? candidates[0] : null;
}

/** Regex untuk mengambil kandidat dari MongoDB: tak peka huruf, spasi ujung boleh. */
export function memberCodePattern(code: string): RegExp {
  const escaped = normalizeMemberCode(code).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*${escaped}\\s*$`, "i");
}
