import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';

const EVERY_MS = 10 * 60_000;   // scellement automatique toutes les 10 minutes
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

interface SealRow { id: bigint; sealed_at: Date; first_log_id: bigint; last_log_id: bigint; row_count: number; rows_hash: string; prev_seal_hash: string | null; seal_hash: string }

/**
 * Scellement du journal d'audit : toutes les 10 minutes, les nouvelles traces sont
 * regroupées sous un sceau (empreinte SHA-256) qui reprend l'empreinte du sceau
 * précédent. La vérification recalcule tout : une trace supprimée ou modifiée,
 * même directement en base, est détectée.
 */
@Injectable()
export class AuditSealService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Audit');
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => this.seal('5 minutes').catch((e) => this.logger.error(`Scellement impossible : ${e.message}`)), EVERY_MS);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Scelle les traces non scellées plus anciennes que « margin ». */
  async seal(margin = '5 minutes') {
    const rows = await this.prisma.$queryRaw<SealRow[]>`SELECT * FROM fn_audit_seal(${margin}::interval)`;
    return rows[0] ? this.map(rows[0]) : null;
  }

  async sealNow() {
    const s = await this.seal('1 second');
    await this.audit.log({ action: 'create', entity: 'audit_seals', entityId: s ? String(s.id) : undefined, purpose: 'Scellement manuel du journal' });
    return { sealed: s, message: s ? `${s.rowCount} trace(s) scellée(s)` : 'Aucune nouvelle trace à sceller' };
  }

  async list() {
    const [rows, unsealed] = await Promise.all([
      this.prisma.$queryRaw<SealRow[]>`SELECT * FROM audit_seals ORDER BY id DESC LIMIT 20`,
      this.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE id > COALESCE((SELECT max(last_log_id) FROM audit_seals), 0)`,
    ]);
    return { lastSeals: rows.map((r) => this.map(r)), unsealedLogs: unsealed[0]?.n ?? 0, latestSealHash: rows[0]?.seal_hash ?? null };
  }

  /** Recalcule chaque sceau et la chaîne ; s'arrête au premier sceau cassé. */
  async verify() {
    const seals = await this.prisma.$queryRaw<SealRow[]>`SELECT * FROM audit_seals ORDER BY id`;
    let prev: SealRow | null = null;
    let logs = 0;
    for (const s of seals) {
      const problems: string[] = [];
      if (prev && s.prev_seal_hash !== prev.seal_hash) problems.push('le sceau ne reprend pas l\'empreinte du sceau précédent');
      if (prev && s.first_log_id !== prev.last_log_id + 1n) problems.push('des traces manquent entre deux sceaux');
      const [h] = await this.prisma.$queryRaw<{ row_count: number; rows_hash: string }[]>`SELECT * FROM fn_audit_rows_hash(${s.first_log_id}, ${s.last_log_id})`;
      if (h.row_count !== s.row_count) problems.push(`${s.row_count - h.row_count} trace(s) supprimée(s) ou ajoutée(s) après scellement`);
      else if (h.rows_hash !== s.rows_hash) problems.push('au moins une trace a été modifiée après scellement');
      const expected = sha([s.prev_seal_hash ?? '', s.first_log_id, s.last_log_id, s.row_count, s.rows_hash].join('|'));
      if (expected !== s.seal_hash) problems.push('le sceau lui-même a été altéré');
      if (problems.length) {
        await this.audit.log({ action: 'read', entity: 'audit_seals', entityId: String(s.id), purpose: `Vérification : ÉCHEC au sceau ${s.id}` });
        return { intact: false, sealsChecked: seals.indexOf(s) + 1, brokenSeal: { ...this.map(s), problems }, message: `Journal altéré : sceau n° ${s.id} (traces ${s.first_log_id} à ${s.last_log_id})` };
      }
      logs += s.row_count;
      prev = s;
    }
    await this.audit.log({ action: 'read', entity: 'audit_seals', purpose: `Vérification : ${seals.length} sceau(x) intact(s)` });
    return { intact: true, sealsChecked: seals.length, logsChecked: logs, latestSealHash: prev?.seal_hash ?? null, message: seals.length ? 'Journal intact' : 'Aucun sceau pour l\'instant' };
  }

  private map(r: SealRow) {
    return {
      id: Number(r.id), sealedAt: r.sealed_at, firstLogId: Number(r.first_log_id), lastLogId: Number(r.last_log_id),
      rowCount: r.row_count, rowsHash: r.rows_hash, prevSealHash: r.prev_seal_hash, sealHash: r.seal_hash,
    };
  }
}
