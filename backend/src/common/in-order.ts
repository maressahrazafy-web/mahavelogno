/**
 * Exécute des requêtes Prisma l'une après l'autre et renvoie leurs résultats dans l'ordre.
 *
 * À utiliser à la place de Promise.all quand les requêtes passent par une transaction (tx) :
 * une transaction n'a qu'une connexion, et lui envoyer plusieurs requêtes en même temps
 * provoque l'avertissement « client.query() when the client is already executing a query »
 * (interdit dans la prochaine version de pg). Les requêtes Prisma ne partent qu'au moment
 * où on les attend : les attendre une par une suffit à les enchaîner.
 */
export async function inOrder<T extends readonly unknown[]>(queries: [...T]): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const results: unknown[] = [];
  for (const q of queries) results.push(await q);
  return results as { -readonly [K in keyof T]: Awaited<T[K]> };
}
