import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DocumentStorage } from './storage.js';
import { PdfService } from './pdf.service.js';
import { ConsentsController, ConsentsService } from './consents.js';

@Module({
  controllers: [DocumentsController, ConsentsController],
  providers: [DocumentsService, DocumentStorage, PdfService, ConsentsService],
  exports: [DocumentsService, PdfService],
})
export class DocumentsModule {}
