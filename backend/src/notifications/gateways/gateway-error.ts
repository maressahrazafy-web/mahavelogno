/** Échec d'envoi. « permanent » : inutile de réessayer (numéro ou adresse invalide, refus définitif). */
export class GatewayError extends Error {
  constructor(message: string, readonly permanent = false) {
    super(message);
  }
}

/** Appel HTTP avec délai maximal ; une coupure réseau devient une erreur temporaire. */
export async function httpCall(url: string, init: RequestInit, timeoutMs = 15_000): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const err = e as Error;
    throw new GatewayError(err.name === 'TimeoutError' ? 'Délai dépassé : la passerelle ne répond pas' : `Réseau indisponible : ${err.message}`);
  }
}

/** 4xx (hors 408 et 429) = refus définitif ; le reste = temporaire. */
export const isPermanentStatus = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429;
