#!/usr/bin/env node
/**
 * Définit le mot de passe d'un compte (activation par l'administrateur).
 *
 *   npm run user:password -- dr.rakotomalala@mahavelogno.mg
 *        -> demande le mot de passe au clavier (il ne s'affiche pas)
 *
 *   npm run user:password -- --all
 *        -> même mot de passe pour TOUS les comptes du personnel (base de démo uniquement)
 *
 * Le mot de passe est haché avec Argon2id. L'utilisateur devra le changer
 * à sa première connexion.
 */
import 'dotenv/config';
import argon2 from 'argon2';
import pg from 'pg';

const RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{10,128}$/;
const target = process.argv[2];

if (!target) {
  console.error('Usage : npm run user:password -- <e-mail>   ou   npm run user:password -- --all');
  process.exit(1);
}

/** Lecture masquée du mot de passe dans le terminal (fonctionne aussi par copier-coller). */
let pending = '';
const lines = [];
const waiters = [];
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  for (const ch of chunk) {
    if (ch === '\u0003') process.exit(130);
    if (ch === '\r' || ch === '\n') {
      if (ch === '\n' && pending === '' && lastWasCR) { lastWasCR = false; continue; }
      lastWasCR = ch === '\r';
      lines.push(pending);
      pending = '';
    } else if (ch === '\u007f' || ch === '\b') {
      pending = pending.slice(0, -1);
    } else {
      pending += ch;
    }
  }
  while (lines.length && waiters.length) { process.stdout.write('\n'); waiters.shift()(lines.shift()); }
});
let lastWasCR = false;
function askHidden(question) {
  process.stdout.write(question);
  process.stdin.setRawMode?.(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    if (lines.length) { process.stdout.write('\n'); resolve(lines.shift()); } else waiters.push(resolve);
  });
}

const password = await askHidden('Nouveau mot de passe : ');
if (!RULE.test(password)) {
  console.error('Refusé : au moins 10 caractères, dont une majuscule, une minuscule et un chiffre.');
  process.exit(1);
}
const confirm = await askHidden('Confirmez le mot de passe : ');
if (confirm !== password) {
  console.error('Les deux saisies ne correspondent pas.');
  process.exit(1);
}

process.stdin.setRawMode?.(false);
process.stdin.pause();

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const hash = await argon2.hash(password, { type: argon2.argon2id });

const res = target === '--all'
  ? await client.query(
      `UPDATE users SET password_hash = $1, must_change_password = true, failed_login_count = 0, locked_until = NULL
        WHERE deleted_at IS NULL RETURNING email`, [hash])
  : await client.query(
      `UPDATE users SET password_hash = $1, must_change_password = true, failed_login_count = 0, locked_until = NULL
        WHERE email = $2 AND deleted_at IS NULL RETURNING email`, [hash, target]);

await client.end();
if (res.rowCount === 0) {
  console.error(`Aucun compte trouvé pour « ${target} ».`);
  process.exit(1);
}
console.log(`Mot de passe défini pour ${res.rowCount} compte(s) :`);
for (const r of res.rows) console.log(`  - ${r.email}`);
console.log('Chaque utilisateur devra le changer à sa première connexion.');
