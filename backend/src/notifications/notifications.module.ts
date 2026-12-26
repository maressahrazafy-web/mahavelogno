import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { MessagesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';
import { DispatcherService } from './dispatcher.service.js';
import { SMS_GATEWAY, createSmsGateway } from './gateways/sms.gateway.js';
import { MAIL_GATEWAY, createMailGateway } from './gateways/mail.gateway.js';

const env = (c: ConfigService<Env, true>) => ({
  ...process.env,
  SMS_DRIVER: c.get('SMS_DRIVER', { infer: true }), SMS_SENDER_NAME: c.get('SMS_SENDER_NAME', { infer: true }),
  ORANGE_CLIENT_ID: c.get('ORANGE_CLIENT_ID', { infer: true }), ORANGE_CLIENT_SECRET: c.get('ORANGE_CLIENT_SECRET', { infer: true }),
  ORANGE_SENDER_ADDRESS: c.get('ORANGE_SENDER_ADDRESS', { infer: true }), SMS_HTTP_URL: c.get('SMS_HTTP_URL', { infer: true }),
  SMS_HTTP_TOKEN: c.get('SMS_HTTP_TOKEN', { infer: true }), SMS_HTTP_BODY: c.get('SMS_HTTP_BODY', { infer: true }),
  MAIL_DRIVER: c.get('MAIL_DRIVER', { infer: true }), MAIL_FROM: c.get('MAIL_FROM', { infer: true }),
  SMTP_HOST: c.get('SMTP_HOST', { infer: true }), SMTP_PORT: c.get('SMTP_PORT', { infer: true }), SMTP_SECURE: c.get('SMTP_SECURE', { infer: true }),
  SMTP_USER: c.get('SMTP_USER', { infer: true }), SMTP_PASSWORD: c.get('SMTP_PASSWORD', { infer: true }), OUTBOX_DIR: c.get('OUTBOX_DIR', { infer: true }),
}) as unknown as Env;

@Global()
@Module({
  imports: [DocumentsModule],
  controllers: [NotificationsController, MessagesController],
  providers: [
    NotificationsService, MessagesService, DispatcherService,
    { provide: SMS_GATEWAY, inject: [ConfigService], useFactory: (c: ConfigService<Env, true>) => createSmsGateway(env(c)) },
    { provide: MAIL_GATEWAY, inject: [ConfigService], useFactory: (c: ConfigService<Env, true>) => createMailGateway(env(c)) },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
