import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';
import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';

export const CONSENT_TYPES = ['data_processing', 'sms_contact', 'email_contact', 'whatsapp_contact', 'data_sharing', 'portal_access', 'care_procedure'] as const;
export const CONSENT_FR: Record<string, string> = {
  data_processing: 'Traitement des données de santé', sms_contact: 'Contact par SMS', email_contact: 'Contact par e-mail', whatsapp_contact: 'Contact par WhatsApp',
  data_sharing: 'Partage avec d\'autres professionnels', portal_access: 'Accès au portail patient', care_procedure: 'Soin ou intervention',
};
const METHOD_FR: Record<string, string> = { paper: 'Formulaire papier signé', digital: 'Signature électronique', verbal: 'Accord oral' };

export class RecordConsentDto {
  @ApiProperty({ enum: CONSENT_TYPES, example: 'sms_contact' })
  @IsIn(CONSENT_TYPES, { message: 'Type de consentement inconnu' })
  consentType: (typeof CONSENT_TYPES)[number];

  @ApiProperty({ type: Boolean, example: true, description: 'true : accord ; false : refus' })
  @Transform(({ value }) => value === true || value === 'true' ? true : value === false || value === 'false' ? false : value) @IsBoolean({ message: 'Indiquez true (accord) ou false (refus)' })
  granted: boolean;

  @ApiPropertyOptional({ enum: ['paper', 'digital', 'verbal'], default: 'paper' })
  @IsOptional() @IsIn(['paper', 'digital', 'verbal'])
  method?: 'paper' | 'digital' | 'verbal';

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-formulaire-scanne', description: 'Formulaire signé déposé (POST /documents, catégorie consent_form)' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de document invalide' })
  documentId?: string;
}

/**
 * Consentements du patient (RGPD / loi malgache sur les données personnelles).
 * Rien n'est jamais effacé : chaque accord, refus ou retrait est une nouvelle ligne datée et signée.
 * Le refus des SMS est respecté par l'envoi des messages.
 */
@Injectable()
export class ConsentsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(patientId: string) {
    const p = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!p) throw new NotFoundException('Patient introuvable');
    const rows = await this.prisma.patientConsent.findMany({ where: { patientId }, include: { collectedByUser: true }, orderBy: { collectedAt: 'desc' } });
    await this.audit.log({ action: 'read', entity: 'patient_consents', patientId, purpose: 'Consultation des consentements' });
    const map = (c: (typeof rows)[number]) => ({
      id: c.id, consentType: c.consentType, label: CONSENT_FR[c.consentType], granted: c.granted, active: c.granted && !c.revokedAt,
      method: c.method, methodLabel: METHOD_FR[c.method] ?? c.method, documentId: c.documentId, collectedBy: c.collectedByUser?.email ?? null,
      collectedAt: c.collectedAt, revokedAt: c.revokedAt,
    });
    return {
      patient: { id: p.id, patientNo: p.patientNo, name: `${p.lastName} ${p.firstName}` },
      current: CONSENT_TYPES.map((t) => {
        const last = rows.find((r) => r.consentType === t);
        return { consentType: t, label: CONSENT_FR[t], status: !last ? 'not_asked' : last.granted && !last.revokedAt ? 'granted' : 'refused',
          statusLabel: !last ? 'Non demandé' : last.granted && !last.revokedAt ? 'Accordé' : last.revokedAt ? 'Retiré' : 'Refusé', since: last ? (last.revokedAt ?? last.collectedAt) : null };
      }),
      history: rows.map(map),
    };
  }

  async record(patientId: string, dto: RecordConsentDto, user: AuthUser) {
    const p = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!p) throw new NotFoundException('Patient introuvable');
    if (dto.documentId) {
      const d = await this.prisma.document.findFirst({ where: { id: dto.documentId, deletedAt: null } });
      if (!d) throw new NotFoundException('Document introuvable');
      if (d.patientId !== patientId) throw new ConflictException('Ce document concerne un autre patient');
      if (d.category !== 'consent_form') throw new BadRequestException('Le document doit être un formulaire de consentement (catégorie consent_form)');
    }
    if ((dto.method ?? 'paper') === 'paper' && dto.granted && dto.consentType === 'data_sharing' && !dto.documentId) {
      throw new BadRequestException('Le partage des données exige le formulaire signé (documentId)');
    }
    await this.prisma.withAudit(async (tx) => {
      await tx.patientConsent.create({
        data: { patientId, consentType: dto.consentType, granted: dto.granted, method: dto.method ?? 'paper', documentId: dto.documentId ?? null, collectedBy: user.id },
      });
      if (!dto.granted) await this.cancelPending(tx, patientId, dto.consentType);
    });
    return this.list(patientId);
  }

  async revoke(patientId: string, consentId: string) {
    const c = await this.prisma.patientConsent.findUnique({ where: { id: consentId } });
    if (!c || c.patientId !== patientId) throw new NotFoundException('Consentement introuvable');
    if (!c.granted) throw new ConflictException('Ce consentement était un refus : il n\'y a rien à retirer');
    if (c.revokedAt) throw new ConflictException('Ce consentement a déjà été retiré');
    const newer = await this.prisma.patientConsent.findFirst({ where: { patientId, consentType: c.consentType, collectedAt: { gt: c.collectedAt } } });
    if (newer) throw new ConflictException('Un consentement plus récent existe pour ce type : retirez celui-ci');
    await this.prisma.withAudit(async (tx) => {
      await tx.patientConsent.update({ where: { id: consentId }, data: { revokedAt: new Date() } });
      await this.cancelPending(tx, patientId, c.consentType);
    });
    return this.list(patientId);
  }

  /** Refus ou retrait d'un canal de contact : les messages encore en attente sur ce canal sont annulés tout de suite. */
  private async cancelPending(tx: Tx, patientId: string, consentType: string) {
    const channel = ({ sms_contact: 'sms', email_contact: 'email', whatsapp_contact: 'whatsapp' } as const)[consentType as 'sms_contact'];
    if (!channel) return;
    await tx.notification.updateMany({
      where: { patientId, channel, status: 'queued' },
      data: { status: 'cancelled', errorMessage: 'Annulé : le patient a refusé ou retiré son accord pour ce canal' },
    });
  }
}

@ApiTags('Consentements')
@ApiBearerAuth()
@Controller('patients/:patientId/consents')
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Get()
  @Permissions('patients:read')
  @ApiOperation({ summary: 'Consentements du patient : état actuel par type et historique complet' })
  list(@Param('patientId', new ParseUUIDPipe()) patientId: string) { return this.consents.list(patientId); }

  @Post()
  @Permissions('patients:update')
  @ApiOperation({ summary: 'Enregistrer un accord ou un refus (une nouvelle ligne, rien n\'est effacé)' })
  @ApiBody({ type: RecordConsentDto, examples: {
    'Refus des SMS': { value: { consentType: 'sms_contact', granted: false, method: 'verbal' } },
    'Accord avec formulaire signé': { value: { consentType: 'data_sharing', granted: true, method: 'paper', documentId: 'REMPLACEZ-par-l-id-du-formulaire-scanne' } },
  } })
  record(@Param('patientId', new ParseUUIDPipe()) patientId: string, @Body() dto: RecordConsentDto, @CurrentUser() user: AuthUser) { return this.consents.record(patientId, dto, user); }

  @Post(':consentId/revoke')
  @HttpCode(200)
  @Permissions('patients:update')
  @ApiOperation({ summary: 'Retrait d\'un consentement par le patient (daté)' })
  revoke(@Param('patientId', new ParseUUIDPipe()) patientId: string, @Param('consentId', new ParseUUIDPipe()) consentId: string) { return this.consents.revoke(patientId, consentId); }
}
