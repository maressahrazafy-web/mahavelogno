import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ example: 'dr.rakotomalala@mahavelogno.mg' })
  @IsEmail({}, { message: 'Adresse e-mail invalide' })
  email: string;

  @ApiProperty({ example: '••••••••••' })
  @IsString() @MinLength(1, { message: 'Mot de passe obligatoire' }) @MaxLength(200)
  password: string;
}

export class RefreshDto {
  @ApiProperty({ description: 'Jeton de rafraîchissement reçu à la connexion' })
  @IsString() @MinLength(20) @MaxLength(200)
  refreshToken: string;
}

/** Politique : 10 caractères minimum, avec majuscule, minuscule et chiffre. */
export const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{10,128}$/;
export const PASSWORD_RULE_MESSAGE =
  'Le mot de passe doit contenir au moins 10 caractères, dont une majuscule, une minuscule et un chiffre';

export class ChangePasswordDto {
  @ApiProperty()
  @IsString() @MaxLength(200)
  currentPassword: string;

  @ApiProperty({ description: PASSWORD_RULE_MESSAGE })
  @IsString() @Matches(PASSWORD_RULE, { message: PASSWORD_RULE_MESSAGE })
  newPassword: string;
}

export class TokensResponse {
  @ApiProperty() accessToken: string;
  @ApiProperty({ description: 'Durée de validité du jeton d\'accès, en secondes' }) expiresIn: number;
  @ApiProperty() refreshToken: string;
  @ApiProperty({ description: 'Si vrai, seul le changement de mot de passe est autorisé' }) mustChangePassword: boolean;
  @ApiProperty({ description: 'Si vrai, seule l\'activation de la double authentification est autorisée' }) mfaSetupRequired: boolean;
  @ApiPropertyOptional({ description: 'Après un code de secours : codes restants' }) recoveryCodesRemaining?: number;
}

/** Réponse de /auth/login quand la double authentification est active : pas encore de jeton d'accès. */
export class MfaChallengeResponse {
  @ApiProperty({ example: true }) mfaRequired: true;
  @ApiProperty({ description: 'À renvoyer à POST /auth/mfa/verify avec le code (valable 5 minutes)' }) mfaToken: string;
  @ApiProperty({ example: 300 }) expiresIn: number;
}

const CODE6 = /^\d{6}$/;
const CODE6_MSG = 'Le code de l\'application comporte 6 chiffres';

export class MfaVerifyDto {
  @ApiProperty({ description: 'Jeton reçu de POST /auth/login' })
  @IsString() @MinLength(20) @MaxLength(2000)
  mfaToken: string;

  @ApiPropertyOptional({ example: '123456', description: 'Code à 6 chiffres de l\'application' })
  @IsOptional() @Matches(CODE6, { message: CODE6_MSG })
  code?: string;

  @ApiPropertyOptional({ example: 'AB7K-9QXM', description: 'Ou un code de secours (téléphone perdu)' })
  @IsOptional() @IsString() @MaxLength(20)
  recoveryCode?: string;
}

export class MfaEnableDto {
  @ApiProperty({ example: '123456' }) @Matches(CODE6, { message: CODE6_MSG }) code: string;
  @ApiProperty({ description: 'Mot de passe actuel (confirmation)' }) @IsString() @MaxLength(200) password: string;
}

export class MfaDisableDto {
  @ApiProperty({ description: 'Mot de passe actuel' }) @IsString() @MaxLength(200) password: string;
  @ApiPropertyOptional({ example: '123456' }) @IsOptional() @Matches(CODE6, { message: CODE6_MSG }) code?: string;
  @ApiPropertyOptional({ example: 'AB7K-9QXM' }) @IsOptional() @IsString() @MaxLength(20) recoveryCode?: string;
}

export class MfaCodesDto {
  @ApiProperty({ description: 'Mot de passe actuel' }) @IsString() @MaxLength(200) password: string;
  @ApiProperty({ example: '123456' }) @Matches(CODE6, { message: CODE6_MSG }) code: string;
}
