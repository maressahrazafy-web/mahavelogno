import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import QRCode from 'qrcode';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../../audit/audit.service.js';
import type { Env } from '../../config/env.js';
import type { AuthUser } from '../auth.types.js';
import { SessionCache } from '../session-cache.js';
import { base32Encode, currentStep, newSecret, otpauthUri, verifyTotp } from './totp.js';

const MAX_FAILS = 5;
const CODES = 10;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';   // sans 0/O, 1/I/L : pas de confusion à la lecture

export type SecondFactor = { code?: string; recoveryCode?: string };

/**
 * Double authentification par code à 6 chiffres (application d'authentification).
 *  - le secret est chiffré (AES-256-GCM, MFA_ENCRYPTION_KEY) et n'apparaît jamais dans le journal ;
 *  - un code n'est accepté qu'une fois (anti-rejeu) ; 5 codes faux verrouillent le compte ;
 *  - 10 codes de secours à usage unique, stockés sous forme d'empreinte.
 */
@Injectable()
export class MfaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private key(): Buffer {
    const k = this.config.get('MFA_ENCRYPTION_KEY', { infer: true });
    if (!k) throw new ServiceUnavailableException({ code: 'MFA_NOT_CONFIGURED', message: 'Double authentification indisponible : MFA_ENCRYPTION_KEY n\'est pas configurée dans .env' });
    return Buffer.from(k, 'base64');
  }

  private encrypt(secret: Buffer): Uint8Array<ArrayBuffer> {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key(), iv);
    const ct = Buffer.concat([c.update(secret), c.final()]);
    return new Uint8Array(Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), ct]));
  }

  private decrypt(blob: Uint8Array): Buffer {
    const b = Buffer.from(blob);
    try {
      const d = createDecipheriv('aes-256-gcm', this.key(), b.subarray(1, 13));
      d.setAuthTag(b.subarray(13, 29));
      return Buffer.concat([d.update(b.subarray(29)), d.final()]);
    } catch (e) {
      if (e instanceof ServiceUnavailableException) throw e;
      throw new ServiceUnavailableException({ code: 'MFA_KEY_MISMATCH', message: 'Secret de double authentification illisible : MFA_ENCRYPTION_KEY a changé. Demandez à l\'administrateur de réinitialiser votre double authentification.' });
    }
  }

  private hashCode(code: string): string {
    return createHmac('sha256', this.key()).update(code.replace(/[\s-]/g, '').toUpperCase()).digest('hex');
  }

  private newCodes(): string[] {
    return Array.from({ length: CODES }, () => {
      const s = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
      return `${s.slice(0, 4)}-${s.slice(4)}`;
    });
  }

  private async checkPassword(userId: string, password: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await argon2.verify(u.passwordHash, password).catch(() => false))) throw new BadRequestException('Mot de passe incorrect');
    return u;
  }

  /** La double authentification est-elle obligatoire pour ce compte ? (réglage + rôle) */
  async requiredFor(userId: string): Promise<{ required: boolean; enforced: boolean; roles: string[] }> {
    const s = await this.prisma.setting.findFirst({ where: { key: 'security.mfa_enforced', facilityId: null } });
    const roles = await this.prisma.userRole.findMany({ where: { userId, role: { requiresMfa: true } }, include: { role: true } });
    const codes = roles.map((r) => r.role.code);
    const enforced = s?.value === true;
    return { required: enforced && codes.length > 0, enforced, roles: codes };
  }

  async status(userId: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const remaining = await this.prisma.userRecoveryCode.count({ where: { userId, usedAt: null } });
    const req = await this.requiredFor(userId);
    return {
      enabled: u.mfaEnabled, enabledAt: u.mfaEnabledAt, setupInProgress: !!u.mfaPendingSecretEnc && !u.mfaEnabled,
      recoveryCodesRemaining: u.mfaEnabled ? remaining : 0,
      required: req.required, recommended: req.roles.length > 0, sensitiveRoles: req.roles,
      configured: !!this.config.get('MFA_ENCRYPTION_KEY', { infer: true }),
    };
  }

  /** Étape 1 : nouveau secret (pas encore actif) et QR code à scanner. */
  async setup(user: AuthUser) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (u.mfaEnabled) throw new ConflictException('La double authentification est déjà active : désactivez-la d\'abord pour changer de téléphone');
    const secret = newSecret();
    await this.prisma.user.update({ where: { id: user.id }, data: { mfaPendingSecretEnc: this.encrypt(secret) } });
    const issuer = this.config.get('MFA_ISSUER', { infer: true });
    const uri = otpauthUri(secret, u.email, issuer);
    return {
      otpauthUri: uri,
      qrCode: await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 2, width: 240 }),
      manualKey: base32Encode(secret).match(/.{1,4}/g)!.join(' '),
      issuer, account: u.email,
      instructions: 'Scannez le QR code avec Google Authenticator, Microsoft Authenticator ou FreeOTP, puis envoyez le code à 6 chiffres affiché pour confirmer (POST /auth/mfa/enable).',
    };
  }

  /** Étape 2 : confirmation par un premier code ; renvoie les codes de secours (affichés une seule fois). */
  async enable(user: AuthUser, code: string, password: string) {
    const u = await this.checkPassword(user.id, password);
    if (u.mfaEnabled) throw new ConflictException('La double authentification est déjà active');
    if (!u.mfaPendingSecretEnc) throw new ConflictException('Commencez par POST /auth/mfa/setup pour obtenir le QR code');
    const secret = this.decrypt(u.mfaPendingSecretEnc);
    const step = verifyTotp(secret, code);
    if (step === null) throw new BadRequestException('Code incorrect : vérifiez l\'heure du téléphone (réglage automatique) et saisissez le code affiché maintenant');
    const codes = this.newCodes();
    await this.prisma.withAudit(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { mfaEnabled: true, mfaSecretEnc: this.encrypt(secret), mfaPendingSecretEnc: null, mfaEnabledAt: new Date(), mfaLastStep: BigInt(step), mfaFailedCount: 0 },
      });
      await tx.userRecoveryCode.deleteMany({ where: { userId: user.id } });
      await tx.userRecoveryCode.createMany({ data: codes.map((c) => ({ userId: user.id, codeHash: this.hashCode(c) })) });
      // Les autres sessions (ouvertes sans double authentification) sont fermées
      await tx.userSession.updateMany({ where: { userId: user.id, revokedAt: null, id: { not: user.sessionId } }, data: { revokedAt: new Date() } });
    });
    SessionCache.clear();
    await this.audit.log({ action: 'update', entity: 'user_mfa', entityId: user.id, userId: user.id, purpose: 'Double authentification activée' });
    return codes;
  }

  async disable(user: AuthUser, password: string, f: SecondFactor) {
    await this.checkPassword(user.id, password);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!u.mfaEnabled) throw new ConflictException('La double authentification n\'est pas active');
    const req = await this.requiredFor(user.id);
    if (req.required) throw new ForbiddenException(`Double authentification obligatoire pour votre rôle (${req.roles.join(', ')}) : elle ne peut pas être désactivée`);
    await this.checkSecondFactor(user.id, f);
    await this.clear(user.id);
    await this.audit.log({ action: 'update', entity: 'user_mfa', entityId: user.id, userId: user.id, purpose: 'Double authentification désactivée par l\'utilisateur' });
  }

  async regenerateCodes(user: AuthUser, password: string, code: string) {
    await this.checkPassword(user.id, password);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!u.mfaEnabled) throw new ConflictException('La double authentification n\'est pas active');
    await this.checkSecondFactor(user.id, { code });
    const codes = this.newCodes();
    await this.prisma.$transaction([
      this.prisma.userRecoveryCode.deleteMany({ where: { userId: user.id } }),
      this.prisma.userRecoveryCode.createMany({ data: codes.map((c) => ({ userId: user.id, codeHash: this.hashCode(c) })) }),
    ]);
    await this.audit.log({ action: 'update', entity: 'user_mfa', entityId: user.id, userId: user.id, purpose: 'Nouveaux codes de secours générés (les anciens ne marchent plus)' });
    return codes;
  }

  /**
   * Vérifie le second facteur (code de l'application ou code de secours).
   * 5 erreurs : compte verrouillé (même durée que pour les mots de passe).
   */
  async checkSecondFactor(userId: string, f: SecondFactor): Promise<{ method: 'totp' | 'recovery_code'; recoveryCodesRemaining?: number }> {
    if (!!f.code === !!f.recoveryCode) throw new BadRequestException('Indiquez soit le code à 6 chiffres de l\'application, soit un code de secours');
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (u.lockedUntil && u.lockedUntil > new Date()) {
      throw new ForbiddenException(`Compte temporairement verrouillé après plusieurs échecs. Réessayez après ${u.lockedUntil.toLocaleTimeString('fr-FR', { timeZone: 'Indian/Antananarivo' })}.`);
    }
    if (!u.mfaEnabled || !u.mfaSecretEnc) throw new ConflictException('La double authentification n\'est pas active sur ce compte');

    if (f.code) {
      const step = verifyTotp(this.decrypt(u.mfaSecretEnc), f.code);
      if (step !== null && (u.mfaLastStep === null || BigInt(step) > u.mfaLastStep)) {
        await this.prisma.user.update({ where: { id: userId }, data: { mfaLastStep: BigInt(step), mfaFailedCount: 0 } });
        return { method: 'totp' };
      }
      await this.fail(u.id, u.mfaFailedCount, step !== null ? 'code_reused' : 'wrong_code');
      throw new UnauthorizedException(step !== null ? 'Ce code a déjà été utilisé : attendez le code suivant (30 secondes)' : 'Code incorrect');
    }
    const hash = this.hashCode(f.recoveryCode!);
    const used = await this.prisma.userRecoveryCode.updateMany({ where: { userId, codeHash: hash, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count === 1) {
      await this.prisma.user.update({ where: { id: userId }, data: { mfaFailedCount: 0 } });
      const remaining = await this.prisma.userRecoveryCode.count({ where: { userId, usedAt: null } });
      await this.audit.log({ action: 'update', entity: 'user_mfa', entityId: userId, userId, purpose: `Code de secours utilisé (il en reste ${remaining})` });
      return { method: 'recovery_code', recoveryCodesRemaining: remaining };
    }
    await this.fail(u.id, u.mfaFailedCount, 'wrong_recovery_code');
    throw new UnauthorizedException('Code de secours incorrect ou déjà utilisé');
  }

  private async fail(userId: string, current: number, reason: string) {
    const attempts = current + 1;
    const lock = attempts >= MAX_FAILS;
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        mfaFailedCount: lock ? 0 : attempts,
        ...(lock ? { lockedUntil: new Date(Date.now() + this.config.get('LOGIN_LOCK_MINUTES', { infer: true }) * 60_000) } : {}),
      },
    });
    await this.audit.log({ action: 'login_failed', entity: 'user_mfa', entityId: userId, userId, details: { reason, attempts, locked: lock } });
  }

  private async clear(userId: string) {
    await this.prisma.withAudit(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { mfaEnabled: false, mfaSecretEnc: null, mfaPendingSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null, mfaFailedCount: 0 } });
      await tx.userRecoveryCode.deleteMany({ where: { userId } });
      await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
    SessionCache.clear();
  }

  /** Téléphone perdu et plus de codes de secours : l'administrateur réinitialise (l'utilisateur la réactive ensuite). */
  async adminReset(targetId: string, actor: AuthUser, reason: string) {
    if (targetId === actor.id) throw new ForbiddenException('Vous ne pouvez pas réinitialiser votre propre double authentification : demandez à un autre administrateur');
    const u = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!u || u.deletedAt) throw new NotFoundException('Compte introuvable');
    if (!u.mfaEnabled && !u.mfaPendingSecretEnc) throw new ConflictException('La double authentification n\'est pas active sur ce compte');
    await this.clear(targetId);
    await this.audit.log({ action: 'update', entity: 'user_mfa', entityId: targetId, purpose: `Double authentification réinitialisée par l'administrateur : ${reason}` });
    return { userId: targetId, email: u.email, mfaEnabled: false, sessionsClosed: true };
  }

  /** Pour la connexion : tentative de second facteur sans jeton valide → même verrouillage. */
  get currentStep() { return currentStep(); }
}
