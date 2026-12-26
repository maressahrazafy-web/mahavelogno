import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { SessionCache } from './session-cache.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.js';
import type { AccessTokenPayload, AuthUser, MfaChallengePayload } from './auth.types.js';
import type { MfaChallengeResponse, TokensResponse } from './dto.js';
import { MfaService, type SecondFactor } from './mfa/mfa.service.js';

const INVALID = 'Adresse e-mail ou mot de passe incorrect';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly mfa: MfaService,
  ) {}

  /** Connexion par e-mail et mot de passe. */
  async login(email: string, password: string): Promise<TokensResponse | MfaChallengeResponse> {
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (!user || user.deletedAt || user.status === 'disabled') {
      await argon2.hash(password);   // même durée de réponse : on ne révèle pas si le compte existe
      await this.audit.log({ action: 'login_failed', entity: 'users', details: { email, reason: 'unknown_or_disabled' } });
      throw new UnauthorizedException(INVALID);
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await this.audit.log({ action: 'login_failed', entity: 'users', entityId: user.id, userId: user.id, details: { reason: 'locked' } });
      throw new ForbiddenException(
        `Compte temporairement verrouillé après plusieurs échecs. Réessayez après ${user.lockedUntil.toLocaleTimeString('fr-FR', { timeZone: 'Indian/Antananarivo' })}.`,
      );
    }

    const ok = user.passwordHash.startsWith('$argon2') && (await argon2.verify(user.passwordHash, password).catch(() => false));
    if (!ok) {
      const attempts = user.failedLoginCount + 1;
      const max = this.config.get('LOGIN_MAX_ATTEMPTS', { infer: true });
      const lock = attempts >= max;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: lock ? 0 : attempts,
          lockedUntil: lock ? new Date(Date.now() + this.config.get('LOGIN_LOCK_MINUTES', { infer: true }) * 60_000) : undefined,
        },
      });
      await this.audit.log({ action: 'login_failed', entity: 'users', entityId: user.id, userId: user.id, details: { attempts, locked: lock } });
      if (!user.passwordHash.startsWith('$argon2')) {
        throw new UnauthorizedException('Compte non activé : demandez à l\'administrateur de définir votre mot de passe');
      }
      throw new UnauthorizedException(INVALID);
    }

    if (argon2.needsRehash(user.passwordHash)) {
      await this.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await this.hashPassword(password) } });
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });

    RequestContext.setUser(user.id);
    if (user.mfaEnabled) {
      // Mot de passe juste : il reste le code de l'application
      const payload: MfaChallengePayload = { sub: user.id, typ: 'mfa' };
      const mfaToken = await this.jwt.signAsync(payload, { expiresIn: 300, audience: 'mahavelogno-mfa' });
      return { mfaRequired: true, mfaToken, expiresIn: 300 };
    }
    const tokens = await this.issueTokens(user.id, ['pwd']);
    await this.audit.log({ action: 'login', entity: 'users', entityId: user.id, userId: user.id });
    return tokens;
  }

  /** Deuxième étape de la connexion : code de l'application ou code de secours. */
  async verifyMfa(mfaToken: string, f: SecondFactor): Promise<TokensResponse> {
    let p: MfaChallengePayload;
    try {
      p = await this.jwt.verifyAsync<MfaChallengePayload>(mfaToken, { audience: 'mahavelogno-mfa' });
    } catch {
      throw new UnauthorizedException('Délai dépassé (5 minutes) : reconnectez-vous avec votre mot de passe');
    }
    if (p.typ !== 'mfa') throw new UnauthorizedException('Jeton invalide');
    const user = await this.prisma.user.findUnique({ where: { id: p.sub } });
    if (!user || user.deletedAt || user.status !== 'active') throw new UnauthorizedException(INVALID);
    RequestContext.setUser(user.id);
    const r = await this.mfa.checkSecondFactor(user.id, f);
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
    const tokens = await this.issueTokens(user.id, ['pwd', r.method === 'totp' ? 'otp' : 'rcv']);
    await this.audit.log({ action: 'login', entity: 'users', entityId: user.id, userId: user.id, details: { mfa: r.method } });
    return { ...tokens, ...(r.recoveryCodesRemaining !== undefined ? { recoveryCodesRemaining: r.recoveryCodesRemaining } : {}) };
  }

  /** Nouveau jeton d'accès à partir d'un jeton de rafraîchissement (rotation). */
  async refresh(refreshToken: string): Promise<TokensResponse> {
    const session = await this.prisma.userSession.findUnique({ where: { refreshTokenHash: sha256(refreshToken) } });
    if (!session || session.expiresAt < new Date()) {
      throw new UnauthorizedException('Session expirée, veuillez vous reconnecter');
    }
    if (session.revokedAt) {
      // Jeton déjà utilisé : probable vol. Toutes les sessions de l'utilisateur sont fermées.
      await this.prisma.userSession.updateMany({ where: { userId: session.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log({ action: 'permission_denied', entity: 'user_sessions', entityId: session.id, userId: session.userId, details: { reason: 'refresh_token_reuse' } });
      throw new UnauthorizedException('Session invalide, veuillez vous reconnecter');
    }
    const user = await this.prisma.user.findUnique({ where: { id: session.userId } });
    if (!user || user.deletedAt || user.status !== 'active') {
      throw new UnauthorizedException('Compte désactivé');
    }
    await this.prisma.userSession.update({ where: { id: session.id }, data: { revokedAt: new Date(), lastUsedAt: new Date() } });
    return this.issueTokens(user.id, user.mfaEnabled ? ['pwd', 'otp'] : ['pwd']);
  }

  async logout(sessionId: string): Promise<void> {
    await this.prisma.userSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
    SessionCache.clear();
    await this.audit.log({ action: 'logout', entity: 'user_sessions', entityId: sessionId });
  }

  async changePassword(user: AuthUser, current: string, next: string): Promise<TokensResponse> {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await argon2.verify(u.passwordHash, current).catch(() => false))) {
      throw new BadRequestException('Mot de passe actuel incorrect');
    }
    if (current === next) {
      throw new BadRequestException('Le nouveau mot de passe doit être différent de l\'actuel');
    }
    const passwordHash = await this.hashPassword(next);
    await this.prisma.withAudit((tx) =>
      tx.user.update({
        where: { id: user.id },
        data: { passwordHash, mustChangePassword: false, passwordChangedAt: new Date() },
      }),
    );
    // Les autres sessions sont fermées par sécurité
    await this.prisma.userSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    SessionCache.clear();
    return this.issueTokens(user.id, u.mfaEnabled ? ['pwd', 'otp'] : ['pwd']);
  }

  /** Profil de l'utilisateur connecté : identité, rôles, permissions, fiche personnel. */
  async me(user: AuthUser) {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      include: { staff: { include: { specialty: true, department: true } } },
    });
    return {
      id: u.id,
      email: u.email,
      preferredLanguage: u.preferredLanguage,
      mfaEnabled: u.mfaEnabled,
      mfaSetupRequired: user.mfaSetupPending,
      lastLoginAt: u.lastLoginAt,
      mustChangePassword: u.mustChangePassword,
      roles: user.roles,
      permissions: user.permissions,
      staff: u.staff && {
        id: u.staff.id,
        title: u.staff.title,
        lastName: u.staff.lastName,
        firstName: u.staff.firstName,
        staffType: u.staff.staffType,
        specialty: u.staff.specialty?.name ?? null,
        department: u.staff.department?.name ?? null,
        facilityId: u.staff.facilityId,
      },
    };
  }

  hashPassword(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id });
  }

  /** Crée une session et les deux jetons. Rôles et permissions sont relus en base. */
  async issueTokens(userId: string, amr: string[] = ['pwd']): Promise<TokensResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        staff: { select: { id: true } },
        userRolesAsUser: { include: { role: { include: { rolePermissions: { include: { permission: true } } } } } },
      },
    });
    const roles = [...new Set(user.userRolesAsUser.map((ur) => ur.role.code))];
    const perms = [...new Set(user.userRolesAsUser.flatMap((ur) => ur.role.rolePermissions.map((rp) => rp.permission.code)))].sort();

    const mfaSetup = !user.mfaEnabled && (await this.mfa.requiredFor(userId)).required;
    const refreshToken = randomBytes(48).toString('base64url');
    const ctx = RequestContext.get();
    const session = await this.prisma.userSession.create({
      data: {
        userId,
        refreshTokenHash: sha256(refreshToken),
        userAgent: ctx?.userAgent ?? null,
        ip: ctx?.ip ?? null,
        expiresAt: new Date(Date.now() + this.config.get('REFRESH_TOKEN_TTL_DAYS', { infer: true }) * 86_400_000),
      },
    });

    const payload: AccessTokenPayload = {
      sub: userId,
      email: user.email,
      roles,
      perms,
      staffId: user.staff?.id ?? null,
      sid: session.id,
      ...(user.mustChangePassword ? { pwc: true } : {}),
      ...(mfaSetup ? { mfs: true } : {}),
      amr,
    };
    const expiresIn = this.config.get('JWT_ACCESS_TTL_SECONDS', { infer: true });
    return {
      accessToken: await this.jwt.signAsync(payload, { expiresIn }),
      expiresIn,
      refreshToken,
      mustChangePassword: user.mustChangePassword,
      mfaSetupRequired: mfaSetup,
    };
  }
}
