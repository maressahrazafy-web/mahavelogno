import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types.js';

export const IS_PUBLIC_KEY = 'isPublic';
export const PERMISSIONS_KEY = 'permissions';
export const ALLOW_PASSWORD_CHANGE_PENDING = 'allowPasswordChangePending';

/** Route accessible sans être connecté. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Permissions exigées (toutes). Exemple : @Permissions('patients:read')
 * Les codes sont ceux de la table `permissions`.
 */
export const Permissions = (...codes: string[]) => SetMetadata(PERMISSIONS_KEY, codes);

/** Route utilisable même si l'utilisateur doit encore changer son mot de passe. */
export const AllowPasswordChangePending = () => SetMetadata(ALLOW_PASSWORD_CHANGE_PENDING, true);
/** Route accessible tant que la double authentification obligatoire n'est pas encore activée. */
export const ALLOW_MFA_SETUP_PENDING = 'allowMfaSetupPending';
export const AllowMfaSetupPending = () => SetMetadata(ALLOW_MFA_SETUP_PENDING, true);

/** Utilisateur connecté (issu du jeton d'accès). */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
