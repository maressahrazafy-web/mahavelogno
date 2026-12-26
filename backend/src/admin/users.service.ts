import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as argon2 from 'argon2';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SessionCache } from '../auth/session-cache.js';
import { paginate } from '../common/pagination.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { CreateUserDto, ReasonDto, SetRolesDto, UpdateUserDto, UsersQueryDto } from './dto.js';

const STATUS_FR: Record<string, string> = { active: 'Actif', locked: 'Verrouillé', disabled: 'Désactivé' };
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;

/** Mot de passe provisoire lisible (sans 0/O, 1/l/I), avec majuscule, minuscule et chiffre. */
export function temporaryPassword(): string {
  const U = 'ABCDEFGHJKLMNPQRSTUVWXYZ', L = 'abcdefghijkmnpqrstuvwxyz', D = '23456789', A = U + L + D;
  const pick = (s: string) => s[randomInt(s.length)];
  const chars = [pick(U), pick(L), pick(D), ...Array.from({ length: 9 }, () => pick(A))];
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

const include = {
  staff: { include: { department: true, specialty: true } },
  userRolesAsUser: { include: { role: true } },
} satisfies Prisma.UserInclude;
type FullUser = Prisma.UserGetPayload<{ include: typeof include }>;

/**
 * Comptes du personnel. Un compte n'est jamais supprimé (traçabilité) : il est
 * désactivé. Toute modification de droits ferme les sessions ouvertes du compte,
 * pour que les nouveaux droits s'appliquent tout de suite.
 */
@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(q: UsersQueryDto) {
    const s = q.q?.trim();
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      AND: [
        { userRolesAsUser: { none: { role: { code: 'PATIENT' } } } },
        q.role ? { userRolesAsUser: { some: { role: { code: q.role } } } } : {},
      ],
      ...(q.status === 'locked' ? { lockedUntil: { gt: new Date() } } : q.status ? { status: q.status } : {}),
      ...(s ? { OR: [{ email: { contains: s, mode: 'insensitive' } }, { staff: { OR: [{ lastName: { contains: s, mode: 'insensitive' } }, { firstName: { contains: s, mode: 'insensitive' } }] } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({ where, include, orderBy: { email: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.user.count({ where }),
    ]);
    return paginate(rows.map((u) => this.map(u)), total, q);
  }

  async findOne(id: string) {
    const u = await this.load(id);
    const [sessions, logins] = await Promise.all([
      this.prisma.userSession.findMany({ where: { userId: id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastUsedAt: 'desc' } }),
      this.prisma.auditLog.findMany({ where: { userId: id, action: { in: ['login', 'login_failed'] } }, orderBy: { occurredAt: 'desc' }, take: 10 }),
    ]);
    return {
      ...this.map(u),
      openSessions: sessions.map((s) => ({ id: s.id, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, ip: s.ip, userAgent: s.userAgent?.slice(0, 120) ?? null })),
      recentLogins: logins.map((l) => ({ at: l.occurredAt, success: l.action === 'login', ip: l.ip })),
    };
  }

  /** Crée le compte avec un mot de passe provisoire, affiché une seule fois, à changer à la 1re connexion. */
  async create(dto: CreateUserDto, user: AuthUser) {
    if (dto.staff && dto.staffId) throw new BadRequestException('Indiquez soit une nouvelle fiche (staff), soit une fiche existante (staffId), pas les deux');
    if (await this.prisma.user.findFirst({ where: { email: dto.email } })) throw new ConflictException(`Un compte existe déjà avec l'adresse ${dto.email}`);
    const roles = await this.roles(dto.roles);
    const admin = await this.adminStaff(user);
    let existingStaff: { id: string } | null = null;
    if (dto.staffId) {
      existingStaff = await this.prisma.staff.findFirst({ where: { id: dto.staffId, deletedAt: null } });
      if (!existingStaff) throw new NotFoundException('Fiche du personnel introuvable');
      if ((existingStaff as { userId?: string | null }).userId) throw new ConflictException('Cette fiche du personnel a déjà un compte');
    }
    let departmentId: string | null = null, specialtyId: string | null = null;
    if (dto.staff?.departmentCode) {
      const d = await this.prisma.department.findFirst({ where: { facilityId: admin.facilityId, code: dto.staff.departmentCode } });
      if (!d) throw new BadRequestException(`Service « ${dto.staff.departmentCode} » inconnu`);
      departmentId = d.id;
    }
    if (dto.staff?.specialtyCode) {
      const sp = await this.prisma.specialty.findFirst({ where: { code: dto.staff.specialtyCode, isActive: true } });
      if (!sp) throw new BadRequestException(`Spécialité « ${dto.staff.specialtyCode} » inconnue`);
      specialtyId = sp.id;
    }
    const password = temporaryPassword();
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const id = await this.prisma.withAudit(async (tx) => {
      const u = await tx.user.create({ data: { email: dto.email, phone: dto.phone?.replace(/\s/g, '') ?? null, passwordHash, mustChangePassword: true } });
      await tx.userRole.createMany({ data: roles.map((r) => ({ userId: u.id, roleId: r.id, grantedBy: user.id })) });
      if (dto.staff) {
        await tx.staff.create({
          data: {
            userId: u.id, facilityId: admin.facilityId, departmentId, specialtyId, staffType: dto.staff.staffType, title: dto.staff.title ?? null,
            lastName: dto.staff.lastName, firstName: dto.staff.firstName, licenseNo: dto.staff.licenseNo ?? null, phone: dto.phone?.replace(/\s/g, '') ?? null,
          },
        });
      } else if (existingStaff) {
        await tx.staff.update({ where: { id: existingStaff.id }, data: { userId: u.id } });
      }
      return u.id;
    });
    return {
      ...(await this.findOne(id)),
      temporaryPassword: password,
      notice: 'Mot de passe provisoire affiché une seule fois : transmettez-le à la personne, elle devra le changer à sa première connexion',
    };
  }

  async update(id: string, dto: UpdateUserDto) {
    const u = await this.load(id);
    if (dto.email && dto.email !== u.email && (await this.prisma.user.findFirst({ where: { email: dto.email, id: { not: id } } }))) {
      throw new ConflictException(`Un compte existe déjà avec l'adresse ${dto.email}`);
    }
    await this.prisma.withAudit((tx) => tx.user.update({
      where: { id }, data: { email: dto.email, phone: dto.phone?.replace(/\s/g, ''), preferredLanguage: dto.preferredLanguage },
    }));
    return this.findOne(id);
  }

  async setRoles(id: string, dto: SetRolesDto, user: AuthUser) {
    const u = await this.load(id);
    const roles = await this.roles(dto.roles);
    const had = u.userRolesAsUser.some((r) => r.role.code === 'SYSADMIN');
    const keeps = roles.some((r) => r.code === 'SYSADMIN');
    if (had && !keeps) {
      if (id === user.id) throw new ForbiddenException('Vous ne pouvez pas retirer votre propre rôle d\'administrateur');
      await this.ensureAnotherAdmin(id);
    }
    await this.prisma.withAudit(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: id, roleId: { notIn: roles.map((r) => r.id) } } });
      const current = u.userRolesAsUser.map((r) => r.roleId);
      const add = roles.filter((r) => !current.includes(r.id));
      if (add.length) await tx.userRole.createMany({ data: add.map((r) => ({ userId: id, roleId: r.id, grantedBy: user.id })) });
      await this.revokeSessions(tx, id);
    });
    return this.findOne(id);
  }

  async disable(id: string, dto: ReasonDto, user: AuthUser) {
    const u = await this.load(id);
    if (id === user.id) throw new ForbiddenException('Vous ne pouvez pas désactiver votre propre compte');
    if (u.status === 'disabled') throw new ConflictException('Ce compte est déjà désactivé');
    if (u.userRolesAsUser.some((r) => r.role.code === 'SYSADMIN')) await this.ensureAnotherAdmin(id);
    await this.prisma.withAudit(async (tx) => {
      await tx.user.update({ where: { id }, data: { status: 'disabled' } });
      await tx.staff.updateMany({ where: { userId: id }, data: { isActive: false } });   // n'apparaît plus dans les agendas
      await this.revokeSessions(tx, id);
    });
    await this.audit.log({ action: 'update', entity: 'users', entityId: id, purpose: `Désactivation : ${dto.reason}` });
    return this.findOne(id);
  }

  async enable(id: string) {
    const u = await this.load(id);
    if (u.status === 'active' && !(u.lockedUntil && u.lockedUntil > new Date())) throw new ConflictException('Ce compte est déjà actif');
    await this.prisma.withAudit(async (tx) => {
      await tx.user.update({ where: { id }, data: { status: 'active', failedLoginCount: 0, lockedUntil: null } });
      await tx.staff.updateMany({ where: { userId: id }, data: { isActive: true } });
    });
    return this.findOne(id);
  }

  /** Déverrouillage après trop d'échecs de connexion. */
  async unlock(id: string) {
    const u = await this.load(id);
    if (!(u.lockedUntil && u.lockedUntil > new Date()) && u.failedLoginCount === 0) throw new ConflictException('Ce compte n\'est pas verrouillé');
    await this.prisma.withAudit((tx) => tx.user.update({ where: { id }, data: { failedLoginCount: 0, mfaFailedCount: 0, lockedUntil: null, status: u.status === 'locked' ? 'active' : u.status } }));
    return this.findOne(id);
  }

  /** Nouveau mot de passe provisoire (oubli) ; toutes les sessions sont fermées. */
  async resetPassword(id: string, user: AuthUser) {
    const u = await this.load(id);
    if (id === user.id) throw new ForbiddenException('Pour votre propre compte, utilisez le changement de mot de passe');
    if (u.status === 'disabled') throw new ConflictException('Compte désactivé : réactivez-le d\'abord');
    const password = temporaryPassword();
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await this.prisma.withAudit(async (tx) => {
      await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null } });
      await this.revokeSessions(tx, id);
    });
    await this.audit.log({ action: 'update', entity: 'users', entityId: id, purpose: 'Réinitialisation du mot de passe par l\'administrateur' });
    return { id, email: u.email, temporaryPassword: password, notice: 'Mot de passe provisoire affiché une seule fois ; il devra être changé à la prochaine connexion' };
  }

  async revokeAll(id: string) {
    await this.load(id);
    const n = await this.prisma.withAudit((tx) => this.revokeSessions(tx, id));
    return { id, revokedSessions: n };
  }

  // ------------------------------------------------------------------
  private async revokeSessions(tx: Tx, userId: string) {
    const r = await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    SessionCache.clear();
    return r.count;
  }

  /** On ne peut pas retirer le dernier administrateur actif. */
  private async ensureAnotherAdmin(exceptUserId: string) {
    const others = await this.prisma.user.count({
      where: { id: { not: exceptUserId }, status: 'active', deletedAt: null, userRolesAsUser: { some: { role: { code: 'SYSADMIN' } } } },
    });
    if (!others) throw new ConflictException('C\'est le dernier administrateur actif : créez d\'abord un autre administrateur');
  }

  private async roles(codes: string[]) {
    const uniq = [...new Set(codes)];
    if (uniq.includes('PATIENT')) throw new BadRequestException('Le rôle PATIENT est réservé au portail patient');
    const roles = await this.prisma.role.findMany({ where: { code: { in: uniq } } });
    const unknown = uniq.filter((c) => !roles.some((r) => r.code === c));
    if (unknown.length) throw new BadRequestException(`Rôle inconnu : ${unknown.join(', ')} (voir GET /admin/roles)`);
    return roles;
  }

  private async adminStaff(user: AuthUser) {
    const s = user.staffId ? await this.prisma.staff.findUnique({ where: { id: user.staffId } }) : null;
    if (s) return s;
    const f = await this.prisma.facility.findFirst();
    if (!f) throw new ConflictException('Aucun établissement configuré');
    return { facilityId: f.id };
  }

  private async load(id: string): Promise<FullUser> {
    const u = await this.prisma.user.findFirst({ where: { id, deletedAt: null }, include });
    if (!u) throw new NotFoundException('Compte introuvable');
    return u;
  }

  private map(u: FullUser) {
    const locked = !!u.lockedUntil && u.lockedUntil > new Date();
    const status = locked && u.status === 'active' ? 'locked' : u.status;
    return {
      id: u.id, email: u.email, phone: u.phone, status, statusLabel: STATUS_FR[status], lockedUntil: locked ? u.lockedUntil : null,
      failedLogins: u.failedLoginCount, mustChangePassword: u.mustChangePassword, mfaEnabled: u.mfaEnabled, preferredLanguage: u.preferredLanguage,
      roles: u.userRolesAsUser.map((r) => ({ code: r.role.code, name: r.role.name })),
      staff: u.staff ? {
        id: u.staff.id, name: staffName(u.staff), staffType: u.staff.staffType, department: u.staff.department?.code ?? null,
        specialty: u.staff.specialty?.name ?? null, licenseNo: u.staff.licenseNo, isActive: u.staff.isActive,
      } : null,
      lastLoginAt: u.lastLoginAt, passwordChangedAt: u.passwordChangedAt, createdAt: u.createdAt,
    };
  }
}
