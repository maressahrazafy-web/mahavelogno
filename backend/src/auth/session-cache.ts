/**
 * Petit cache des sessions vérifiées (quelques secondes) : évite une requête
 * en base à chaque appel, tout en appliquant presque aussitôt une désactivation
 * de compte ou une révocation de sessions. Les actions d'administration le vident.
 */
const TTL_MS = 5_000;
const cache = new Map<string, { ok: boolean; until: number }>();

export const SessionCache = {
  get(sid: string): boolean | undefined {
    const e = cache.get(sid);
    if (!e || e.until < Date.now()) return undefined;
    return e.ok;
  },
  set(sid: string, ok: boolean) {
    if (cache.size > 10_000) cache.clear();
    cache.set(sid, { ok, until: Date.now() + TTL_MS });
  },
  clear() { cache.clear(); },
};
