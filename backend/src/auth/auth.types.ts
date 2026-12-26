/** Contenu du jeton d'accès (JWT). */
export interface AccessTokenPayload {
  sub: string;          // id de l'utilisateur
  email: string;
  roles: string[];      // codes de rôles : DOCTOR, NURSE…
  perms: string[];      // codes de permissions : patients:read…
  staffId: string | null;
  sid: string;          // id de la session (refresh token)
  pwc?: boolean;        // changement de mot de passe obligatoire
  mfs?: boolean;        // double authentification obligatoire pas encore activée
  amr?: string[];       // méthodes utilisées à la connexion : pwd, otp, rcv (code de secours)
}

/** Jeton d'étape entre le mot de passe et le code (5 minutes, audience distincte : inutilisable sur l'API). */
export interface MfaChallengePayload {
  sub: string;
  typ: 'mfa';
}

/** Utilisateur connecté, disponible via @CurrentUser(). */
export interface AuthUser {
  id: string;
  email: string;
  roles: string[];
  permissions: string[];
  staffId: string | null;
  sessionId: string;
  mustChangePassword: boolean;
  mfaSetupPending: boolean;
}
