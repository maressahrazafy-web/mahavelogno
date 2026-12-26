import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Env } from '../config/env.js';

const VERSION = 1;   // format : [version 1 octet][IV 12][tag 16][données chiffrées]

export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/**
 * Stockage des documents. Les fichiers sont chiffrés (AES-256-GCM) par l'API
 * AVANT d'être écrits : ni le disque ni le fournisseur S3 ne voient leur contenu.
 * Le chiffrement GCM détecte aussi toute altération du fichier stocké.
 */
@Injectable()
export class DocumentStorage {
  private readonly logger = new Logger('Documents');
  private readonly key?: Buffer;
  private readonly driver: 'local' | 's3';
  private readonly dir: string;
  private readonly s3?: S3Client;
  private readonly bucket?: string;

  constructor(config: ConfigService<Env, true>) {
    const k = config.get('DOCUMENTS_ENCRYPTION_KEY', { infer: true });
    this.key = k ? Buffer.from(k, 'base64') : undefined;
    this.driver = config.get('STORAGE_DRIVER', { infer: true });
    this.dir = resolve(config.get('STORAGE_DIR', { infer: true }));
    if (this.driver === 's3') {
      this.bucket = config.get('S3_BUCKET', { infer: true });
      const endpoint = config.get('S3_ENDPOINT', { infer: true });
      this.s3 = new S3Client({
        region: config.get('S3_REGION', { infer: true }), endpoint, forcePathStyle: !!endpoint,
        credentials: { accessKeyId: config.get('S3_ACCESS_KEY_ID', { infer: true })!, secretAccessKey: config.get('S3_SECRET_ACCESS_KEY', { infer: true })! },
      });
    }
    if (!this.key) this.logger.warn('DOCUMENTS_ENCRYPTION_KEY absente : le dépôt de documents est désactivé (voir .env.example)');
  }

  get ready() { return !!this.key; }

  private requireKey(): Buffer {
    if (!this.key) {
      throw new ServiceUnavailableException({ code: 'STORAGE_NOT_CONFIGURED', message: 'Stockage des documents non configuré : ajoutez DOCUMENTS_ENCRYPTION_KEY dans le fichier .env puis redémarrez' });
    }
    return this.key;
  }

  /** Chiffre et stocke ; renvoie la clé de l'objet. */
  async put(plain: Buffer): Promise<string> {
    const key = this.requireKey();
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    const blob = Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), enc]);
    const d = new Date();
    const objectKey = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomBytes(16).toString('hex')}.enc`;
    if (this.driver === 's3') {
      await this.s3!.send(new PutObjectCommand({ Bucket: this.bucket, Key: objectKey, Body: blob, ContentType: 'application/octet-stream' }));
    } else {
      const path = this.path(objectKey);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, blob, { mode: 0o600 });
      await rename(`${path}.tmp`, path);   // écriture atomique
    }
    return objectKey;
  }

  /** Lit et déchiffre ; une altération du fichier stocké lève une erreur. */
  async get(objectKey: string): Promise<Buffer> {
    const key = this.requireKey();
    let blob: Buffer;
    if (this.driver === 's3') {
      const r = await this.s3!.send(new GetObjectCommand({ Bucket: this.bucket, Key: objectKey }));
      blob = Buffer.from(await r.Body!.transformToByteArray());
    } else {
      blob = await readFile(this.path(objectKey));
    }
    if (blob[0] !== VERSION) throw new Error('Format de document inconnu');
    const d = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 13));
    d.setAuthTag(blob.subarray(13, 29));
    return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
  }

  private path(objectKey: string) {
    const p = resolve(this.dir, objectKey);
    if (!p.startsWith(this.dir + sep)) throw new Error('Clé de document invalide');
    return p;
  }
}
