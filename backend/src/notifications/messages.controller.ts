import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { CurrentUser, Permissions, Public } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import { DispatcherService } from './dispatcher.service.js';
import { MessagesService } from './messages.service.js';
import { DeliveryReceiptDto, DispatchQueryDto, MessagesQueryDto, PreviewTemplateDto, StatsQueryDto, TemplateParamsDto, TestMessageDto, UpdateTemplateDto } from './dto.js';

const ID = new ParseUUIDPipe();

/**
 * Supervision des SMS et e-mails envoyés aux patients.
 * Les routes fixes sont déclarées avant « :id ».
 */
@ApiTags('Messages aux patients (SMS, e-mail)')
@ApiBearerAuth()
@Controller('notifications')
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly dispatcher: DispatcherService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get()
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'SMS et e-mails : en attente, envoyés, en échec… (filtres)' })
  list(@Query() q: MessagesQueryDto) { return this.messages.list(q); }

  @Get('stats')
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'Statistiques du mois : envoyés, échecs, SMS facturés, coût estimé, par opérateur' })
  stats(@Query() q: StatsQueryDto) { return this.messages.stats(q.month); }

  @Post('dispatch')
  @HttpCode(200)
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'Envoyer tout de suite les messages dont l\'heure est venue (sinon automatique toutes les 30 s)' })
  dispatch(@Query() q: DispatchQueryDto) { return this.dispatcher.run({ ignoreQuietHours: q.ignoreQuietHours }); }

  @Post('test')
  @HttpCode(200)
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'Envoi de test vers votre numéro ou votre adresse (vérifie la passerelle)' })
  @ApiBody({ type: TestMessageDto, examples: {
    'SMS': { value: { channel: 'sms', recipient: '034 00 000 00' } },
    'E-mail': { value: { channel: 'email', recipient: 'vous@example.com' } },
    'Échec simulé (réseau)': { value: { channel: 'sms', recipient: '034 12 999 99' } },
  } })
  test(@Body() dto: TestMessageDto, @CurrentUser() user: AuthUser) { return this.messages.test(dto, user); }

  @Get('templates')
  @Permissions('admin:settings')
  @ApiOperation({ summary: 'Modèles des messages (français, malgache), variables autorisées, taille des SMS' })
  templates() { return this.messages.templates(); }

  @Post('templates/preview')
  @HttpCode(200)
  @Permissions('admin:settings')
  @ApiOperation({ summary: 'Aperçu d\'un modèle avec des valeurs d\'exemple (texte final, nombre de SMS, e-mail mis en page)' })
  @ApiBody({ type: PreviewTemplateDto, examples: {
    'SMS enregistré': { value: { code: 'APPT_REMINDER_24H', channel: 'sms', language: 'mg' } },
    'Essai d\'un nouveau texte': { value: { code: 'APPT_REMINDER_24H', channel: 'sms', language: 'fr', body: 'Rappel : RDV demain à {{appointment.time}} avec {{doctor.name}}. Prévenez-nous si vous êtes empêché : {{clinic.phone}}' } },
  } })
  preview(@Body() dto: PreviewTemplateDto) { return this.messages.preview(dto); }

  @Put('templates/:code/:channel/:language')
  @Permissions('admin:settings')
  @ApiParam({ name: 'channel', enum: ['sms', 'email'] })
  @ApiParam({ name: 'language', enum: ['fr', 'mg'] })
  @ApiOperation({ summary: 'Modifier un modèle (les variables sont contrôlées)' })
  updateTemplate(@Param() p: TemplateParamsDto, @Body() dto: UpdateTemplateDto) { return this.messages.updateTemplate(p, dto); }

  @Post('webhooks/sms')
  @Public()
  @HttpCode(200)
  @ApiHeader({ name: 'X-Webhook-Secret', required: false, description: 'Valeur de SMS_WEBHOOK_SECRET (ou paramètre ?secret=)' })
  @ApiOperation({ summary: 'Accusé de réception de l\'opérateur (appelé par la passerelle, pas par l\'application)' })
  webhook(@Body() dto: DeliveryReceiptDto, @Headers('x-webhook-secret') header?: string, @Query('secret') query?: string) {
    const expected = this.config.get('SMS_WEBHOOK_SECRET', { infer: true });
    const given = header ?? query ?? '';
    if (!expected) {
      if (this.dispatcher.sms.name !== 'simulation') throw new ForbiddenException('Accusés de réception désactivés : SMS_WEBHOOK_SECRET non configuré');
    } else if (given.length !== expected.length || !timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new ForbiddenException('Secret invalide');
    }
    return this.messages.receipt(dto);
  }

  @Get(':id')
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'Détail d\'un message : texte exact, taille du SMS, consentement, essais' })
  findOne(@Param('id', ID) id: string) { return this.messages.findOne(id); }

  @Post(':id/retry')
  @HttpCode(200)
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'Relancer un message en échec ou annulé' })
  retry(@Param('id', ID) id: string) { return this.messages.retry(id); }

  @Post(':id/cancel')
  @HttpCode(200)
  @Permissions('notifications:manage')
  @ApiOperation({ summary: 'Annuler un message en attente' })
  cancel(@Param('id', ID) id: string) { return this.messages.cancel(id); }
}
