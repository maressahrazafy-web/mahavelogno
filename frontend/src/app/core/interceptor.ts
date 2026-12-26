import { HttpErrorResponse, HttpInterceptorFn, HttpRequest, HttpResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, from, map, switchMap, throwError } from 'rxjs';
import { SILENT } from './api';
import { AuthService } from './auth.service';
import { I18n } from './i18n.service';
import { Notify } from './notify.service';
import { OfflineOutbox, isNetworkError } from './offline.service';

let lastNetworkToast = 0;

const PUBLIC = ['/auth/login', '/auth/refresh', '/auth/mfa/verify', '/queue/display', '/health'];
const withToken = (req: HttpRequest<unknown>, t: string | null) => (t ? req.clone({ setHeaders: { Authorization: `Bearer ${t}` } }) : req);

/**
 * Ajoute le jeton ; s'il a expiré, le renouvelle une fois puis rejoue la requête.
 * Affiche les erreurs de l'API (en français, telles que l'API les renvoie).
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const notify = inject(Notify);
  const i18n = inject(I18n);
  const isPublic = PUBLIC.some((p) => req.url.includes(p));
  const outbox = inject(OfflineOutbox);
  const offlineRoute = !isPublic && !req.headers.has('X-Offline-Entry') ? outbox.match(req.method, req.url) : undefined;

  /** Sans réseau, une saisie autorisée hors connexion est gardée sur le poste et rejouée plus tard. */
  const queue = () => from(outbox.add(req.method, req.url, req.body, offlineRoute!.key)).pipe(
    map(() => { notify.warn(i18n.t('offline.queued')); return new HttpResponse({ status: 202, body: { offlineQueued: true } as unknown }); }),
  );

  const handle = (e: HttpErrorResponse) => {
    const body = e.error as { code?: string; message?: string | string[] } | null;
    if (e.status === 403 && body?.code === 'PASSWORD_CHANGE_REQUIRED') { void router.navigate(['/change-password']); return throwError(() => e); }
    if (e.status === 403 && body?.code === 'MFA_SETUP_REQUIRED') { void router.navigate(['/account/security'], { queryParams: { required: 1 } }); return throwError(() => e); }
    const net = isNetworkError(e);
    if (net) outbox.reachable.set(false);
    if (net && offlineRoute) return queue();
    if (!req.context.get(SILENT)) {
      if (net) {
        // un seul message toutes les 20 secondes ; rien si le bandeau « hors connexion » est déjà affiché
        if (navigator.onLine && Date.now() - lastNetworkToast > 20_000) { lastNetworkToast = Date.now(); notify.error(i18n.t('common.networkError')); }
      } else if (e.status !== 401) notify.error(Array.isArray(body?.message) ? body!.message.join(' · ') : body?.message ?? i18n.t('common.error'));
    }
    return throwError(() => e);
  };

  if (offlineRoute && typeof navigator !== 'undefined' && !navigator.onLine) return queue();

  return next(isPublic ? req : withToken(req, auth.accessToken)).pipe(
    map((ev) => { if (ev instanceof HttpResponse && !outbox.reachable()) outbox.reachable.set(true); return ev; }),
    catchError((e: HttpErrorResponse) => {
      if (e.status !== 401 || isPublic || isNetworkError(e)) return handle(e);
      return from(auth.refresh()).pipe(
        switchMap((ok) => {
          if (!ok) { void auth.logout(false, true); return throwError(() => e); }
          return next(withToken(req, auth.accessToken)).pipe(catchError(handle));
        }),
      );
    }),
  );
};
