/**
 * Siapa boleh mengubah data pengguna lewat PUT /user.
 *
 * LATAR BELAKANG (Des 2026, audit keamanan). PUT /user dulu tanpa
 * pemeriksaan hak akses: SIAPA PUN yang sudah login bisa mengubah pengguna
 * mana pun, termasuk menaikkan accessLevel dirinya sendiri menjadi
 * administrator.
 *
 * Aturannya sekarang:
 *   - administrator (accessLevel >= 4, sama dengan
 *     AccessInterceptor.administratorRequired) boleh mengubah siapa saja;
 *   - selain itu hanya boleh mengubah DIRINYA SENDIRI, dan accessLevel yang
 *     dikirim harus sama dengan level yang sekarang (tidak bisa naik pangkat).
 */
export const ADMIN_LEVEL = 4;

export interface Actor {
  id: string;
  accessLevel: number | string;
}

export function canUpdateUser(actor: Actor | null, body: { id?: unknown; accessLevel?: unknown }): boolean {
  if (!actor || !actor.id) return false;
  const level = Number(actor.accessLevel);
  if (level >= ADMIN_LEVEL) return true;
  return String(body.id ?? "") === String(actor.id) && Number(body.accessLevel) === level;
}
