import { Body, Controller, Delete, Get, Headers, Param, ParseEnumPipe, ParseUUIDPipe, Post, Query, Res, UploadedFile, UseInterceptors, BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiParam, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { DocumentsService, type StoredFile } from './documents.service.js';
import { PdfService } from './pdf.service.js';
import { CATEGORIES, DeleteDocumentDto, DocumentsQueryDto, OWNER_TYPES, PRINT_KINDS, PrintQueryDto, UploadDocumentDto, type PrintKind } from './dto.js';

const ID = new ParseUUIDPipe();
const contentDisposition = (name: string, inline: boolean) => `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\w.-]/g, '_')}"`;

@ApiTags('Documents')
@ApiBearerAuth()
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService, private readonly pdf: PdfService) {}

  @Post()
  @Permissions('documents:upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: {
    type: 'object', required: ['file', 'category'],
    properties: {
      file: { type: 'string', format: 'binary', description: 'PDF, JPEG, PNG ou WebP' },
      category: { type: 'string', enum: [...CATEGORIES], example: 'scan' },
      patientId: { type: 'string', format: 'uuid' },
      ownerType: { type: 'string', enum: [...OWNER_TYPES] },
      ownerId: { type: 'string', format: 'uuid' },
    },
  } })
  @ApiOperation({ summary: 'Déposer un document (chiffré avant stockage, type vérifié sur le contenu, empreinte SHA-256)' })
  upload(@UploadedFile() file: StoredFile, @Body() dto: UploadDocumentDto, @CurrentUser() user: AuthUser) {
    return this.documents.upload(file, dto, user);
  }

  @Get()
  @Permissions('documents:read')
  @ApiOperation({ summary: 'Documents d\'un patient ou d\'un élément (consultation, séjour…)' })
  list(@Query() q: DocumentsQueryDto) { return this.documents.list(q); }

  @Get('print/:kind/:id')
  @ApiParam({ name: 'kind', enum: PRINT_KINDS })
  @ApiProduces('application/pdf')
  @ApiOperation({ summary: 'Imprimer en PDF : ordonnance, certificat, résultats, compte rendu d\'imagerie, lettre de sortie, facture, reçu' })
  async print(
    @Param('kind', new ParseEnumPipe(PRINT_KINDS, { exceptionFactory: () => new BadRequestException(`Document inconnu : ${PRINT_KINDS.join(', ')}`) })) kind: PrintKind,
    @Param('id', ID) id: string, @Query() q: PrintQueryDto, @CurrentUser() user: AuthUser, @Res() res: Response,
  ) {
    const r = await this.pdf.print(kind, id, user, q.archive === 'true');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition(r.fileName, true));
    if (r.documentId) res.setHeader('X-Document-Id', r.documentId);
    res.send(r.buf);
  }

  @Get(':id')
  @Permissions('documents:read')
  @ApiOperation({ summary: 'Informations d\'un document' })
  meta(@Param('id', ID) id: string) { return this.documents.meta(id); }

  @Get(':id/download')
  @Permissions('documents:read')
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'accès, inscrite au journal d\'audit' })
  @ApiOperation({ summary: 'Télécharger (déchiffré, intégrité vérifiée, accès tracé)' })
  async download(@Param('id', ID) id: string, @Res() res: Response, @Headers('x-access-purpose') purpose?: string) {
    const f = await this.documents.download(id, purpose?.slice(0, 200));
    res.setHeader('Content-Type', f.mimeType);
    res.setHeader('Content-Disposition', contentDisposition(f.fileName, f.mimeType === 'application/pdf' || f.mimeType.startsWith('image/')));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.buf);
  }

  @Delete(':id')
  @Permissions('documents:upload')
  @ApiOperation({ summary: 'Retirer un document (auteur le jour même, ou administrateur ; le fichier est conservé)' })
  remove(@Param('id', ID) id: string, @Body() dto: DeleteDocumentDto, @CurrentUser() user: AuthUser) { return this.documents.remove(id, dto.reason, user); }
}
