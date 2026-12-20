/**
 * Pembatas percobaan login yang gagal.
 *
 * LATAR BELAKANG (Des 2026, audit keamanan). POST /auth tidak punya batas
 * sama sekali: password bisa ditebak terus-menerus. Ditambah lagi hash
 * password lama pernah bocor lewat dump.rdb di repo publik.
 *
 * Aturan (jendela 15 menit, dihitung di Redis):
 *   - 10 kali gagal untuk pasangan IP + username  -> pasangan itu diblokir;
 *   - 30 kali gagal untuk satu username dari IP mana pun -> username itu
 *     diblokir (penebak yang berganti-ganti IP).
 * Login yang berhasil menghapus hitungannya.
 *
 * Kalau Redis bermasalah, pembatas MENGALAH (login tetap diproses) — lebih
 * baik tanpa pembatas sebentar daripada seluruh kantor tidak bisa masuk.
 */

export const LOGIN_MAX_FAILS = 10;
export const LOGIN_USER_MAX_FAILS = 30;
export const LOGIN_WINDOW_SECONDS = 15 * 60;

export interface CounterStore {
  get(key: string): Promise<string | null>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  del(key: string | string[]): Promise<unknown>;
}

function keys(ip: string, username: unknown) {
  const u = String(username ?? "").trim().toLowerCase().slice(0, 100);
  return { pair: `login-fail:${ip}:${u}`, user: `login-fail-user:${u}` };
}

export async function isLoginBlocked(store: CounterStore, ip: string, username: unknown): Promise<boolean> {
  try {
    const k = keys(ip, username);
    const [pair, user] = await Promise.all([store.get(k.pair), store.get(k.user)]);
    return Number(pair || 0) >= LOGIN_MAX_FAILS || Number(user || 0) >= LOGIN_USER_MAX_FAILS;
  } catch {
    return false;
  }
}

export async function recordLoginFailure(store: CounterStore, ip: string, username: unknown): Promise<void> {
  try {
    const k = keys(ip, username);
    for (const key of [k.pair, k.user]) {
      const n = await store.incr(key);
      if (n === 1) await store.expire(key, LOGIN_WINDOW_SECONDS);
    }
  } catch {
    /* mengalah, lihat catatan di atas */
  }
}

export async function clearLoginFailures(store: CounterStore, ip: string, username: unknown): Promise<void> {
  try {
    const k = keys(ip, username);
    await store.del([k.pair, k.user]);
  } catch {
    /* mengalah */
  }
}
