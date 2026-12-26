import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { CurrentUser } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { SearchService } from './search.service.js';

class SearchQueryDto {
  @ApiProperty({ example: 'rakotobe', description: 'Nom, n° de dossier, téléphone, CIN, n° de document (FAC-2026-001781 ou 1781), médicament' })
  @IsString() @Length(2, 100, { message: 'Tapez au moins 2 caractères' })
  q: string;

  @ApiPropertyOptional({ type: Number, default: 5, minimum: 1, maximum: 20, description: 'Résultats par groupe' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20)
  limit: number = 5;
}

@ApiTags('Recherche')
@ApiBearerAuth()
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /** Connecté : chaque groupe est filtré selon les droits de l'utilisateur. */
  @Get()
  @ApiOperation({ summary: 'Recherche globale : patients, documents numérotés, médicaments, personnel (selon vos droits)' })
  find(@Query() q: SearchQueryDto, @CurrentUser() user: AuthUser) { return this.search.search(q.q, user, q.limit); }
}
