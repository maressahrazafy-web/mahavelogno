import { BadRequestException, ConflictException, ForbiddenException, Injectable, InternalServerErrorException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { paginate } from '../common/pagination.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import { DocumentStorage, sha256 } from './storage.js';
import type { DocumentsQueryDto, UploadDocumentDto } from './dto.js';

export const CATEGORY_FR: Record<string, string> = {
  prescription: 'Ordonnance', certificate: 'Certificat', lab_report: 'Résultats d\'analyses', imaging_image: 'Image d\'imagerie', imaging_report: 'Compte rendu d\'imagerie',
  discharge_letter: 'Lettre de sortie', consent_form: 'Formulaire de consentement', id_document: 'Pièce d\'identité', insurance_card: 'Carte d\'assurance',
  invoice: 'Facture', receipt: 'Reçu', scan: 'Document scanné', signature: 'Signature', photo: 'Photo', other: 'Autre',
};
/** Tables des éléments auxquels un document peut être rattaché (liste fermée : pas d'injection). */
const OWNER_TABLE: Record<string, string> = {
  consultation: 'consultations', prescription: 'prescriptions', lab_request: 'lab_requests', imaging_request: 'imaging_requests',
  stay: 'stays', invoice: 'invoices', patient_consent: 'patient_consents',
};
/** Types de fichiers acceptés, reconnus à leur contenu (pas seulement à leur nom). */
const SIGNATURES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];

export interface StoredFile { originalname: string; buffer: Buffer; size: number; mimetype: string }

@Injectable()
export class DocumentsService {
  private readonly maxBytes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: DocumentStorage,
    config: ConfigService<Env, true>,
  ) {
    this.maxBytes = config.get('DOCUMENTS_MAX_MB', { infer: true }) * 1024 * 1024;
  }

  async upload(file: StoredFile | undefined, dto: UploadDocumentDto, user: AuthUser) {
    if (!file?.buffer?.length) throw new BadRequestException('Joignez un fichier (champ « file »)');
    if (file.size > this.maxBytes) throw new PayloadTooLargeException(`Fichier trop gros : ${this.maxBytes / 1024 / 1024} Mo au maximum`);
    const type = SIGNATURES.find((s) => s.test(file.buffer));
    if (!type) throw new BadRequestException('Type de fichier non accepté : PDF, JPEG, PNG ou WebP seulement (le contenu du fichier est vérifié)');
    await this.checkLinks(dto.patientId, dto.ownerType, dto.ownerId);
    const name = this.safeName(file.originalname, type.ext);
    return this.store(file.buffer, { category: dto.category, patientId: dto.patientId, ownerType: dto.ownerType, ownerId: dto.ownerId, fileName: name, mimeType: type.mime }, user);
  }

  /** Enregistre un fichier déjà contrôlé (dépôt, ou PDF produit par l'API). */
  async store(buf: Buffer, meta: { category: string; patientId?: string | null; ownerType?: string | null; ownerId?: string | null; fileName: string; mimeType: string; isSigned?: boolean }, user: AuthUser) {
    const storageKey = await this.storage.put(buf);
    const d = await this.prisma.withAudit((tx) => tx.document.create({
      data: {
        category: meta.category as never, patientId: meta.patientId ?? null, ownerType: meta.ownerType ?? null, ownerId: meta.ownerId ?? null,
        fileName: meta.fileName, mimeType: meta.mimeType, sizeBytes: buf.length, storageKey, sha256: sha256(buf), isSigned: meta.isSigned ?? false, uploadedBy: user.id,
      },
    }));
    return this.meta(d.id);
  }

  async list(q: DocumentsQueryDto) {
    if (!q.patientId && !q.ownerId) throw new BadRequestException('Indiquez un patient (patientId) ou un élément (ownerId)');
    const where: Prisma.DocumentWhereInput = {
      deletedAt: null, ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.ownerType ? { ownerType: q.ownerType } : {}),
      ...(q.ownerId ? { ownerId: q.ownerId } : {}), ...(q.category ? { category: q.category } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.document.findMany({ where, include: { uploadedByUser: true }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.document.count({ where }),
    ]);
    if (q.patientId) await this.audit.log({ action: 'read', entity: 'documents', patientId: q.patientId, purpose: 'Liste des documents du dossier' });
    return paginate(rows.map((d) => this.map(d)), total, q);
  }

  async meta(id: string) {
    const d = await this.prisma.document.findFirst({ where: { id, deletedAt: null }, include: { uploadedByUser: true } });
    if (!d) throw new NotFoundException('Document introuvable');
    return this.map(d);
  }

  /** Téléchargement : déchiffrement, contrôle d'intégrité (empreinte SHA-256), trace d'accès. */
  async download(id: string, purpose?: string) {
    const d = await this.prisma.document.findFirst({ where: { id, deletedAt: null } });
    if (!d) throw new NotFoundException('Document introuvable');
    let buf: Buffer;
    try {
      buf = await this.storage.get(d.storageKey);
    } catch (e) {
      if ((e as { status?: number }).status === 503) throw e;
      throw new InternalServerErrorException({ code: 'DOCUMENT_UNREADABLE', message: 'Fichier introuvable ou altéré dans le stockage : prévenez l\'administrateur' });
    }
    if (sha256(buf) !== d.sha256) throw new InternalServerErrorException({ code: 'DOCUMENT_CORRUPTED', message: 'Le fichier ne correspond plus à son empreinte d\'origine : prévenez l\'administrateur' });
    await this.audit.log({ action: 'read', entity: 'documents', entityId: id, patientId: d.patientId ?? undefined, purpose: purpose ?? 'Téléchargement du document' });
    return { buf, fileName: d.fileName, mimeType: d.mimeType };
  }

  /** Retrait (le fichier chiffré est conservé, le document n'apparaît plus) : auteur le jour même, ou administrateur. */
  async remove(id: string, reason: string, user: AuthUser) {
    const d = await this.prisma.document.findFirst({ where: { id, deletedAt: null } });
    if (!d) throw new NotFoundException('Document introuvable');
    const sameDay = d.createdAt.getTime() > Date.now() - 24 * 3_600_000;
    if (!(d.uploadedBy === user.id && sameDay) && !user.permissions.includes('admin:users')) {
      throw new ForbiddenException('Seul l\'auteur (dans les 24 h) ou un administrateur peut retirer un document');
    }
    await this.prisma.withAudit((tx) => tx.document.update({ where: { id }, data: { deletedAt: new Date() } }));
    await this.audit.log({ action: 'delete', entity: 'documents', entityId: id, patientId: d.patientId ?? undefined, purpose: `Retrait : ${reason}` });
    return { id, removed: true };
  }

  // ------------------------------------------------------------------
  private async checkLinks(patientId?: string, ownerType?: string, ownerId?: string) {
    if (!!ownerType !== !!ownerId) throw new BadRequestException('Indiquez à la fois ownerType et ownerId');
    if (!patientId && !ownerId) throw new BadRequestException('Rattachez le document à un patient (patientId) ou à un élément (ownerType + ownerId)');
    if (patientId && !(await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } }))) throw new NotFoundException('Patient introuvable');
    if (ownerType && ownerId) {
      const rows = await this.prisma.$queryRawUnsafe<{ patient_id: string | null }[]>(`SELECT patient_id FROM ${OWNER_TABLE[ownerType]} WHERE id = $1::uuid`, ownerId);
      if (!rows.length) throw new NotFoundException('Élément de rattachement introuvable');
      if (patientId && rows[0].patient_id && rows[0].patient_id !== patientId) throw new ConflictException('Cet élément concerne un autre patient');
    }
  }

  private safeName(name: string, ext: string) {
    const base = (name || 'document').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 100) || 'document';
    return `${base}.${ext}`;
  }

  private map(d: Prisma.DocumentGetPayload<{ include: { uploadedByUser: true } }>) {
    return {
      id: d.id, category: d.category, categoryLabel: CATEGORY_FR[d.category], fileName: d.fileName, mimeType: d.mimeType, sizeBytes: Number(d.sizeBytes),
      sha256: d.sha256, isSigned: d.isSigned, patientId: d.patientId, ownerType: d.ownerType, ownerId: d.ownerId,
      uploadedBy: d.uploadedByUser?.email ?? null, createdAt: d.createdAt,
    };
  }
}
