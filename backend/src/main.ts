import { BadRequestException, Logger, ValidationPipe, type ValidationError } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

/** Traduit les messages anglais par défaut de class-validator (les messages déjà en français sont gardés). */
function translate(rule: string, msg: string, field: string): string {
  const f = `« ${field} »`;
  const n = msg.match(/-?\d+(\.\d+)?/g)?.at(-1);
  const list = msg.split(': ')[1];
  const fr: Record<string, string> = {
    whitelistValidation: `Champ non autorisé : ${f}`,
    isInt: `${f} doit être un nombre entier`,
    isNumber: `${f} doit être un nombre`,
    min: `${f} doit être au moins ${n}`,
    max: `${f} ne doit pas dépasser ${n}`,
    isString: `${f} doit être un texte`,
    isBoolean: `${f} doit valoir true ou false`,
    isIn: `${f} doit valoir : ${list}`,
    isEnum: `${f} doit valoir : ${list}`,
    isUuid: `${f} doit être un identifiant valide (UUID)`,
    isDateString: `${f} doit être une date au format AAAA-MM-JJ`,
    isEmail: `${f} doit être une adresse e-mail valide`,
    maxLength: `${f} doit contenir au plus ${n} caractères`,
    minLength: `${f} doit contenir au moins ${n} caractères`,
    isLength: `${f} a une longueur invalide`,
    isArray: `${f} doit être une liste`,
    arrayMaxSize: `${f} contient trop d'éléments (maximum ${n})`,
    isNotEmpty: `${f} est obligatoire`,
    matches: `${f} a un format invalide`,
    nestedValidation: `${f} est invalide`,
  };
  // Message personnalisé (déjà en français) : on le garde
  if (!/must|should|property/i.test(msg)) return msg;
  return fr[rule] ?? msg;
}

/** Messages de validation en français (y compris pour les champs non autorisés). */
function validationMessages(errors: ValidationError[], parent = ''): string[] {
  return errors.flatMap((e) => {
    const field = parent ? `${parent}.${e.property}` : e.property;
    const own = Object.entries(e.constraints ?? {}).map(([rule, msg]) => translate(rule, msg, field));
    return [...own, ...validationMessages(e.children ?? [], field)];
  });
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService<Env, true>);

  app.set('trust proxy', 1);             // IP réelle derrière Nginx (journal d'audit)
  app.use(helmet());
  app.enableCors({ origin: config.get('CORS_ORIGINS'), credentials: true });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,                    // ignore les champs non prévus
      forbidNonWhitelisted: true,         // … et les refuse explicitement
      transform: true,
      exceptionFactory: (errors) => new BadRequestException(validationMessages(errors)),
    }),
  );
  app.enableShutdownHooks();

  // Documentation interactive : http://localhost:3000/api/docs
  if (config.get('NODE_ENV') !== 'production') {
    const doc = new DocumentBuilder()
      .setTitle('API Centre Médical Mahavelogno')
      .setDescription('Système d\'information hospitalier. Connectez-vous avec POST /auth/login, puis cliquez sur « Authorize ».')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    // Identifiants d'opération sans « _ » (ex. PatientsSearch) : liens Swagger propres
    const document = SwaggerModule.createDocument(app, doc, {
      operationIdFactory: (controller: string, method: string) =>
        controller.replace(/Controller$/, '') + method.charAt(0).toUpperCase() + method.slice(1),
    });
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: { persistAuthorization: true, tagsSorter: 'alpha' },
    });
  }

  const port = config.get('PORT');
  await app.listen(port);
  Logger.log(`API démarrée : http://localhost:${port}/api/v1  —  documentation : http://localhost:${port}/api/docs`, 'Démarrage');
}
await bootstrap();
