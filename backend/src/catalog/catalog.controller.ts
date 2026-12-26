import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../common/decorators.js';
import { CatalogService } from './catalog.service.js';

/** Référentiels en lecture : CIM-10, médicaments, analyses, examens d'imagerie. */
@ApiTags('Référentiels')
@ApiBearerAuth()
@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('icd10')
  @Permissions('consultations:read')
  @ApiQuery({ name: 'q', required: false, example: 'palu', description: 'Code (ex. B50) ou mot du libellé' })
  @ApiOperation({ summary: 'Rechercher un code CIM-10' })
  icd10(@Query('q') q?: string) {
    return this.catalog.icd10(q);
  }

  @Get('drugs')
  @Permissions('pharmacy:read')
  @ApiQuery({ name: 'q', required: false, example: 'amox', description: 'Nom commercial, DCI ou code' })
  @ApiOperation({ summary: 'Rechercher un médicament (avec le stock disponible)' })
  drugs(@Query('q') q?: string) {
    return this.catalog.drugs(q);
  }

  @Get('lab-tests')
  @Permissions('lab:read')
  @ApiOperation({ summary: 'Catalogue des analyses de laboratoire (avec leurs composants et tarifs)' })
  labTests() {
    return this.catalog.labTests();
  }

  @Get('imaging-exams')
  @Permissions('imaging:read')
  @ApiOperation({ summary: 'Catalogue des examens d\'imagerie (avec tarifs et préparation)' })
  imagingExams() {
    return this.catalog.imagingExams();
  }
}
