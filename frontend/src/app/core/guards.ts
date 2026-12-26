import { inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { CanActivateFn, Router } from '@angular/router';
import { isNetworkError } from './offline.service';
import { AuthService } from './auth.service';

/** Connecté (profil chargé) ; sinon page de connexion avec retour. */
export const authGuard: CanActivateFn = async (_r, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  if (!auth.loggedIn) return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
  if (!auth.me()) {
    try { await auth.loadMe(); } catch (e) {
      // Serveur injoignable : on garde la session ouverte en mode dégradé plutôt qu'un écran vide
      if (isNetworkError(e as HttpErrorResponse) && auth.restoreMe()) return true;
      return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
    }
  }
  const me = auth.me()!;
  if (me.mustChangePassword && !state.url.startsWith('/change-password')) return router.createUrlTree(['/change-password']);
  if (me.mfaSetupRequired && !state.url.startsWith('/account/security')) return router.createUrlTree(['/account/security'], { queryParams: { required: 1 } });
  return true;
};

/** Au moins une des permissions (route data : { perms: [...] }). */
export const permGuard: CanActivateFn = (route) => {
  const auth = inject(AuthService);
  const perms = (route.data?.['perms'] as string[] | undefined) ?? [];
  return auth.can(...perms) ? true : inject(Router).createUrlTree(['/forbidden']);
};

export const guestGuard: CanActivateFn = () => (inject(AuthService).loggedIn ? inject(Router).createUrlTree(['/']) : true);
