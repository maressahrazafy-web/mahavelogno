import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AuditService } from '../audit/audit.service.js';
import { RequestContext } from '../common/request-context.js';
import { ALLOW_MFA_SETUP_PENDING, ALLOW_PASSWORD_CHANGE_PENDING, IS_PUBLIC_KEY, PERMISSIONS_KEY } from '../common/decorators.js';
import type { AccessTokenPayload, AuthUser } from './auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionCache } from './session-cache.js';

/**
 * Garde global n°1 : toute route exige un jeton d'accès valide,
 * sauf celles marquées @Public().
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  /** Session toujours ouverte et compte toujours actif (désactivation, révocation, réinitialisation). */
  private async sessionActive(sid: string): Promise<boolean> {
    const cached = SessionCache.get(sid);
    if (cached !== undefined) return cached;
    const s = await this.prisma.userSession.findUnique({
      where: { id: sid }, select: { revokedAt: true, expiresAt: true, user: { select: { status: true, deletedAt: true } } },
    });
    const ok = !!s && !s.revokedAt && s.expiresAt > new Date() && s.user.status === 'active' && !s.user.deletedAt;
    SessionCache.set(sid, ok);
    return ok;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const [type, token] = (req.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || !token) throw new UnauthorizedException('Authentification requise');

    let p: AccessTokenPayload;
    try {
      p = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch {
      throw new UnauthorizedException('Jeton invalide ou expiré');
    }

    if (!p.sid || !(await this.sessionActive(p.sid))) {
      throw new UnauthorizedException({ code: 'SESSION_ENDED', message: 'Session terminée (déconnexion, compte modifié ou désactivé) : reconnectez-vous' });
    }

    const user: AuthUser = {
      id: p.sub,
      email: p.email,
      roles: p.roles,
      permissions: p.perms,
      staffId: p.staffId,
      sessionId: p.sid,
      mustChangePassword: !!p.pwc,
      mfaSetupPending: !!p.mfs,
    };
    if (user.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_PENDING, targets)) {
      throw new ForbiddenException({ message: 'Vous devez changer votre mot de passe avant de continuer', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    if (user.mfaSetupPending && !this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_SETUP_PENDING, targets)) {
      throw new ForbiddenException({ message: 'Activez la double authentification avant de continuer (POST /auth/mfa/setup)', code: 'MFA_SETUP_REQUIRED' });
    }
    req.user = user;
    RequestContext.setUser(user.id);
    return true;
  }
}

/**
 * Garde global n°2 : vérifie les permissions déclarées avec @Permissions(...).
 * Chaque refus est inscrit dans le journal d'audit.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly audit: AuditService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;

    const req = ctx.switchToHttp().getRequest();
    const user: AuthUser | undefined = req.user;
    const missing = required.filter((p) => !user?.permissions.includes(p));
    if (missing.length === 0) return true;

    await this.audit.log({
      action: 'permission_denied',
      entity: 'route',
      entityId: `${req.method} ${req.originalUrl}`.slice(0, 200),
      details: { missing },
    });
    throw new ForbiddenException(`Accès refusé : permission manquante (${missing.join(', ')})`);
  }
}
