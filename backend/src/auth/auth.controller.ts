import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOkResponse, ApiOperation, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AllowMfaSetupPending, AllowPasswordChangePending, CurrentUser, Public } from '../common/decorators.js';
import { AuthService } from './auth.service.js';
import { ChangePasswordDto, LoginDto, MfaChallengeResponse, MfaCodesDto, MfaDisableDto, MfaEnableDto, MfaVerifyDto, RefreshDto, TokensResponse } from './dto.js';
import { MfaService } from './mfa/mfa.service.js';
import type { AuthUser } from './auth.types.js';

@ApiTags('Authentification')
@ApiExtraModels(TokensResponse, MfaChallengeResponse)
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly mfa: MfaService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })   // 10 essais par minute et par IP
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Connexion (e-mail + mot de passe). Avec la double authentification : renvoie mfaToken, à compléter par POST /auth/mfa/verify' })
  @ApiOkResponse({ schema: { oneOf: [{ $ref: getSchemaPath(TokensResponse) }, { $ref: getSchemaPath(MfaChallengeResponse) }] } })
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto.email, dto.password);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Renouveler le jeton d\'accès (le jeton de rafraîchissement est remplacé)' })
  @ApiOkResponse({ type: TokensResponse })
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @ApiBearerAuth()
  @AllowPasswordChangePending()
  @AllowMfaSetupPending()
  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Déconnexion (ferme la session en cours)' })
  async logout(@CurrentUser() user: AuthUser) {
    await this.auth.logout(user.sessionId);
  }

  @ApiBearerAuth()
  @AllowPasswordChangePending()
  @AllowMfaSetupPending()
  @Post('change-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Changer son mot de passe (obligatoire à la première connexion)' })
  @ApiOkResponse({ type: TokensResponse })
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user, dto.currentPassword, dto.newPassword);
  }

  @ApiBearerAuth()
  @AllowPasswordChangePending()
  @AllowMfaSetupPending()
  @Get('me')
  @ApiOperation({ summary: 'Profil de l\'utilisateur connecté, avec ses rôles et permissions' })
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user);
  }

  // ---------------- Double authentification ----------------

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Connexion, étape 2 : code à 6 chiffres de l\'application (ou code de secours)' })
  @ApiOkResponse({ type: TokensResponse })
  verifyMfa(@Body() dto: MfaVerifyDto) {
    return this.auth.verifyMfa(dto.mfaToken, { code: dto.code, recoveryCode: dto.recoveryCode });
  }

  @ApiBearerAuth()
  @AllowMfaSetupPending()
  @Get('mfa')
  @ApiOperation({ summary: 'État de ma double authentification (active, obligatoire, codes de secours restants)' })
  mfaStatus(@CurrentUser() user: AuthUser) { return this.mfa.status(user.id); }

  @ApiBearerAuth()
  @AllowMfaSetupPending()
  @Post('mfa/setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Activer, étape 1 : QR code à scanner avec l\'application d\'authentification' })
  mfaSetup(@CurrentUser() user: AuthUser) { return this.mfa.setup(user); }

  @ApiBearerAuth()
  @AllowMfaSetupPending()
  @Post('mfa/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Activer, étape 2 : premier code ; renvoie 10 codes de secours (affichés une seule fois) et de nouveaux jetons' })
  async mfaEnable(@CurrentUser() user: AuthUser, @Body() dto: MfaEnableDto) {
    const recoveryCodes = await this.mfa.enable(user, dto.code, dto.password);
    const tokens = await this.auth.issueTokens(user.id, ['pwd', 'otp']);
    await this.auth.logout(user.sessionId);   // l'ancienne session (sans double authentification) est fermée
    return {
      ...tokens, recoveryCodes,
      message: 'Double authentification activée. Notez ou imprimez ces 10 codes de secours et rangez-les en lieu sûr : chacun permet de se connecter une fois sans le téléphone.',
    };
  }

  @ApiBearerAuth()
  @Post('mfa/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Désactiver (mot de passe + code) ; impossible si elle est obligatoire pour votre rôle' })
  async mfaDisable(@CurrentUser() user: AuthUser, @Body() dto: MfaDisableDto) {
    await this.mfa.disable(user, dto.password, { code: dto.code, recoveryCode: dto.recoveryCode });
    return { mfaEnabled: false, message: 'Double authentification désactivée ; toutes vos sessions sont fermées, reconnectez-vous' };
  }

  @ApiBearerAuth()
  @Post('mfa/recovery-codes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Nouveaux codes de secours (les anciens ne marchent plus)' })
  async mfaCodes(@CurrentUser() user: AuthUser, @Body() dto: MfaCodesDto) {
    return { recoveryCodes: await this.mfa.regenerateCodes(user, dto.password, dto.code) };
  }
}
