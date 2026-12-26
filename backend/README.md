# API — Centre Médical Mahavelogno

Backend du système d'information hospitalier : **NestJS 12**, **Prisma 7**, **PostgreSQL 16**.

Cette version contient :

- **Authentification** : connexion, jetons JWT (15 min) et sessions de 7 jours renouvelables, changement de mot de passe obligatoire à la première connexion, verrouillage après 5 échecs, déconnexion.
- **Rôles et permissions** : chaque route vérifie une permission (ex. `patients:read`). Un refus est inscrit dans le journal d'audit.
- **Patients** : recherche, fiche, création (avec signalement des patients ressemblants), modification, dossier médical, constantes, allergies.
- **Agendas** : praticiens, horaires hebdomadaires, absences, calcul des créneaux libres.
- **Rendez-vous** : prise de RDV contrôlée (horaires, absences, chevauchements, surbooking limité), validation des demandes SMS/WhatsApp, confirmation, annulation, report, arrivée, absence, liste d'attente ; SMS de confirmation et de rappel préparés.
- **File d'attente** : tickets du jour, priorité aux urgences, appel du patient suivant, transfert, écran de salle d'attente sans nom de patient, statistiques d'attente.
- **Audit** : chaque modification est tracée par la base avec l'auteur et son adresse IP. Chaque ouverture d'un dossier médical est tracée avec sa finalité.
- **Documentation interactive** (Swagger) pour tester l'API dans le navigateur.

### Organisation du projet

```
mahavelogno/
├── database/   base PostgreSQL : fichier complet, schéma, données de démonstration, requêtes d'exemple
├── backend/    cette API NestJS (ce README)
└── frontend/   interface web Angular + PrimeNG
```

Ordre d'installation : **la base** (prérequis ci-dessous), puis **le backend** (sections 2 à 4), puis **le frontend** (`frontend/README.md`).

---

## 1. Prérequis (une seule fois)

Ces instructions sont pour **macOS** (Mac Apple Silicon M1/M2/M3 ou Intel).

1. **Node.js 24 LTS** : sur <https://nodejs.org>, téléchargez l'installateur macOS (fichier `.pkg`, bouton « LTS ») et lancez-le. Il installe aussi `npm` 11.
   Ouvrez l'application **Terminal** (Cmd + Espace, tapez « Terminal ») et vérifiez :
   ```bash
   node -v    # doit afficher v24…
   npm -v     # doit afficher 11…
   ```
   *Si vous utilisez Homebrew, vous pouvez aussi installer Node avec `brew install node@24`.*
2. **PostgreSQL 16** (installateur EDB avec pgAdmin, ou Postgres.app).
3. **La base de données**, en un seul fichier : `database/mahavelogno_complet.sql` (structure + données de démonstration).
   - Dans pgAdmin : clic droit sur **Databases** → **Create** → **Database…**, nom `mahavelogno`, **Save** ;
     sélectionnez la base `mahavelogno` → **Tools** → **Query Tool** → **Open File** → `mahavelogno_complet.sql` → **F5** (≈ 10 à 40 secondes).
     Un tableau récapitulatif s'affiche à la fin (178 patients, consultations, factures…).
   - Ou dans le Terminal, depuis le dossier `mahavelogno` :
     ```bash
     createdb mahavelogno
     psql -d mahavelogno -v ON_ERROR_STOP=1 -f database/mahavelogno_complet.sql
     ```
   Tous les comptes de démonstration ont le mot de passe **`Clinique2026Demo`** (à changer si la base sert à autre chose qu'une démonstration).
   Le fichier refuse de s'exécuter sur une base qui contient déjà les tables : partez toujours d'une base neuve.

   > Les fichiers `schema_mahavelogno.sql` et `demo_mahavelogno.sql` restent fournis séparément pour qui veut la structure seule.
   > Avec eux, les comptes n'ont pas de mot de passe : voir la section 3.

---

## 2. Installation

Décompressez `mahavelogno.zip` (double-clic), par exemple dans votre dossier **Documents**. Dans le Terminal, placez-vous **dans le dossier `backend`** :

```bash
cd ~/Documents/mahavelogno/backend
npm install
```

*Astuce : tapez `cd ` (avec un espace), puis glissez le dossier `backend` depuis le Finder dans la fenêtre du Terminal, et appuyez sur Entrée.*

Cela télécharge les dépendances et génère le client Prisma (environ 1 minute).

Copiez ensuite le fichier de configuration :

```bash
cp .env.example .env
open -e .env
```

Le fichier s'ouvre dans TextEdit (ou dans VS Code avec `code .env`). Remplacez :

- `VOTRE_MOT_DE_PASSE` par le mot de passe de l'utilisateur `postgres` (celui que vous utilisez dans pgAdmin) ;
- `JWT_ACCESS_SECRET` par une clé aléatoire. Pour en générer une :
  ```bash
  node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
  ```

Enregistrez avec Cmd + S. **TextEdit** : vérifiez que le fichier reste en texte brut (menu Format → « Convertir au format texte » si le menu le propose).

> Si vous avez installé PostgreSQL avec **Postgres.app** au lieu de l'installateur EDB, l'utilisateur est votre nom de session Mac, sans mot de passe :
> `DATABASE_URL="postgresql://VOTRE_NOM_MAC@localhost:5432/mahavelogno?schema=public"`

---

## 3. Mots de passe des comptes

**Base installée avec `mahavelogno_complet.sql`** : rien à faire. Tous les comptes ont le mot de passe **`Clinique2026Demo`** et peuvent se connecter directement (accueil@, dr.rakotomalala@, pharmacie@, caisse@, admin@… `@mahavelogno.mg`).

**Base installée avec `schema_mahavelogno.sql` + `demo_mahavelogno.sql`** : les comptes n'ont pas encore de mot de passe. Pour en donner un, le même pour tous, **à utiliser uniquement sur la base de démo** :

```bash
npm run user:password -- --all
```

Pour un seul compte :

```bash
npm run user:password -- dr.rakotomalala@mahavelogno.mg
```

Le mot de passe est demandé au clavier et ne s'affiche pas (c'est normal sur Mac aussi). Il doit contenir **10 caractères minimum, avec une majuscule, une minuscule et un chiffre**. Chaque utilisateur devra le changer à sa première connexion.

La même commande sert à remplacer `Clinique2026Demo` par un autre mot de passe.

---

## 4. Démarrer l'API

```bash
npm run start:dev
```

Le message `API démarrée : http://localhost:3000/api/v1` s'affiche. L'API redémarre toute seule à chaque modification du code. Pour l'arrêter : **Ctrl + C** dans le Terminal.

> Au premier démarrage, macOS peut demander d'autoriser `node` à accepter des connexions réseau : cliquez **Autoriser**.

---

## 5. Tester avec Swagger (dans le navigateur)

Ouvrez **<http://localhost:3000/api/docs>** dans Safari ou Chrome.

1. **Se connecter** : ouvrez `POST /auth/login`, cliquez **Try it out** et saisissez par exemple :
   ```json
   { "email": "accueil@mahavelogno.mg", "password": "Clinique2026Demo" }
   ```
   Cliquez **Execute**, puis copiez la valeur de `accessToken` dans la réponse.
2. **S'authentifier** : cliquez le bouton **Authorize** en haut de la page, collez le jeton et validez.
3. **Changer le mot de passe** avec `POST /auth/change-password` (obligatoire à la première connexion pour un compte activé avec `npm run user:password` ou créé par l'administrateur ; facultatif avec la base complète). La réponse contient un **nouveau** `accessToken` : refaites l'étape 2 avec celui-ci.
4. **Essayer les routes** : `GET /patients?q=razafy`, `GET /auth/me`…

| Compte | Rôle | Peut notamment |
|---|---|---|
| `accueil@mahavelogno.mg` | Réceptionniste | rechercher, créer et modifier des patients |
| `dr.rakotomalala@mahavelogno.mg` | Médecin | ouvrir les dossiers médicaux, saisir les constantes |
| `infirmiere@mahavelogno.mg` | Infirmière | saisir les constantes et les allergies |
| `caisse@mahavelogno.mg` | Caissière | factures, encaissements, ouverture et clôture de caisse (pas de dossier médical) |
| `finance@mahavelogno.mg` | Responsable financier | remises, remboursements, validation des clôtures, rapport du jour |
| `labo@mahavelogno.mg` | Technicienne de laboratoire | prélever, réceptionner, saisir les résultats |
| `biologiste@mahavelogno.mg` | Biologiste | saisir et **valider** les résultats |
| `radiologie@mahavelogno.mg` | Radiologue | planifier, réaliser, rédiger le compte rendu |
| `pharmacie@mahavelogno.mg` | Pharmacien | délivrer les ordonnances, ventes libres, réceptions, lots |
| `admin@mahavelogno.mg` | Administrateur | comptes, rôles, paramétrage, référentiels, journal d'audit |

---

## 6. Routes disponibles

Toutes les routes commencent par `http://localhost:3000/api/v1`.

| Méthode | Route | Permission | Rôle |
|---|---|---|---|
| GET | `/health` | publique | État de l'API et de la base |
| POST | `/auth/login` | publique | Connexion |
| POST | `/auth/refresh` | publique | Nouveau jeton d'accès (l'ancien jeton de session devient inutilisable) |
| POST | `/auth/change-password` | connecté | Changer son mot de passe |
| POST | `/auth/logout` | connecté | Déconnexion |
| POST | `/auth/mfa/verify` | publique | Connexion, étape 2 : code à 6 chiffres (ou code de secours) |
| GET | `/auth/mfa` | connecté | État de ma double authentification |
| POST | `/auth/mfa/setup`, `/auth/mfa/enable` | connecté | Activer : QR code, puis premier code → 10 codes de secours |
| POST | `/auth/mfa/disable`, `/auth/mfa/recovery-codes` | connecté | Désactiver (si non obligatoire) ; nouveaux codes de secours |
| POST | `/admin/users/:id/mfa/reset` | `admin:users` | Réinitialiser la double authentification d'un compte (téléphone perdu) |
| GET | `/auth/me` | connecté | Profil, rôles et permissions |
| GET | `/patients?q=&page=&pageSize=` | `patients:read` | Recherche (nom, prénom, n° patient, téléphone, CIN) |
| POST | `/patients/duplicates` | `patients:create` | Patients ressemblants (information, avant ou après création) |
| POST | `/patients` | `patients:create` | Créer un patient (jamais bloqué par une ressemblance) |
| GET | `/patients/:id` | `patients:read` | Fiche administrative |
| PATCH | `/patients/:id` | `patients:update` | Modifier l'identité ou les coordonnées |
| GET | `/patients/:id/medical-record` | `records:read` | Dossier médical (en-tête `X-Access-Purpose` : finalité) |
| GET | `/patients/:id/vitals` | `records:read` | Historique des constantes |
| POST | `/patients/:id/vitals` | `vitals:write` | Saisir des constantes (IMC calculé) |
| POST | `/patients/:id/allergies` | `records:write` | Ajouter une allergie |
| GET | `/practitioners?specialty=` | `appointments:read` | Médecins et leurs jours de consultation |
| GET | `/practitioners/:id/availability?from=&days=` | `appointments:read` | Créneaux libres (heure de Madagascar) |
| GET / PUT | `/practitioners/:id/schedule` | lecture / `schedules:manage` | Horaires hebdomadaires |
| GET / POST / DELETE | `/practitioners/:id/absences` | lecture / `schedules:manage` | Absences (renvoie les RDV à reporter) |
| GET | `/appointments?date=&staffId=&status=` | `appointments:read` | Rendez-vous |
| POST | `/appointments` | `appointments:create` | Prendre un RDV |
| GET | `/appointments/:id` | `appointments:read` | Détail, avec les SMS préparés |
| PATCH | `/appointments/:id/validate` | `appointments:validate` | Valider une demande SMS / WhatsApp |
| PATCH | `/appointments/:id/confirm` | `appointments:update` | Le patient confirme |
| PATCH | `/appointments/:id/cancel` | `appointments:update` | Annuler (propose la liste d'attente) |
| POST | `/appointments/:id/reschedule` | `appointments:update` | Reporter |
| POST | `/appointments/:id/check-in` | `appointments:update` + `queue:manage` | Arrivée : ticket de file d'attente |
| PATCH | `/appointments/:id/no-show` | `appointments:update` | Patient non venu |
| GET / POST | `/appointments/waitlist` | lecture / `appointments:create` | Liste d'attente |
| GET | `/queue?staffId=` | `queue:read` | File du jour, dans l'ordre d'appel |
| POST | `/queue/tickets` | `queue:manage` | Ticket pour un patient sans RDV |
| POST | `/queue/call-next` | `queue:manage` | Appeler le patient suivant |
| PATCH | `/queue/tickets/:id/recall`, `start`, `finish`, `absent`, `cancel`, `priority` | `queue:manage` | Suivi du ticket |
| POST | `/queue/tickets/:id/transfer` | `queue:manage` | Orienter vers un autre médecin |
| GET | `/queue/display` | publique | Écran de la salle d'attente (numéros seulement) |
| GET | `/queue/stats` | `queue:read` | Temps d'attente et patients vus par médecin |
| POST | `/consultations` | `consultations:create` | Ouvrir une consultation (depuis un ticket ou directement) |
| GET | `/consultations?patientId=&staffId=&mine=&status=&from=&to=` | `consultations:read` | Liste des consultations |
| GET | `/consultations/:id` | `consultations:read` | Compte rendu complet (en-tête `X-Access-Purpose` conseillé) |
| PATCH | `/consultations/:id` | `consultations:create` | Saisir anamnèse, examen, conclusion (médecin de la consultation) |
| POST | `/consultations/:id/vitals` | `vitals:write` | Constantes liées à la consultation |
| POST / DELETE | `/consultations/:id/diagnoses` | `consultations:create` | Diagnostics CIM-10 (le premier est principal) |
| POST | `/consultations/:id/prescriptions` | `prescriptions:create` | Ordonnance avec contrôle allergies / interactions |
| POST | `/consultations/:id/lab-requests` | `lab:request` | Demande d'analyses |
| POST | `/consultations/:id/imaging-requests` | `imaging:request` | Demande d'imagerie |
| POST | `/consultations/:id/certificates` | `certificates:create` | Certificat ou arrêt de travail (texte prérempli) |
| POST | `/consultations/:id/close` | `consultations:close` | Clôturer (au moins un diagnostic) |
| POST | `/consultations/:id/addenda` | `consultations:create` | Complément après clôture |
| POST | `/consultations/:id/cancel` | `consultations:create` | Annuler une consultation ouverte par erreur (vide) |
| POST | `/prescriptions/check` | `prescriptions:create` | Vérifier des médicaments avant de prescrire |
| GET / PATCH | `/prescriptions/:id`, `/prescriptions/:id/cancel` | lecture / prescripteur | Détail, annulation |
| GET | `/icd10?q=` | `consultations:read` | Recherche CIM-10 (code ou libellé) |
| GET | `/drugs?q=` | `pharmacy:read` | Médicaments avec stock disponible |
| GET | `/lab-tests`, `/imaging-exams` | `lab:read` / `imaging:read` | Catalogues d'analyses et d'imagerie |
| GET | `/lab/requests?stage=&status=&mine=&patientId=&priority=` | `lab:read` | Liste de travail du laboratoire (urgences d'abord) |
| GET | `/lab/requests/:id` | `lab:read` | Échantillons, analyses, normes du patient, résultats |
| POST | `/lab/requests/:id/samples` | `lab:collect` | Prélèvements : étiquettes à code-barres |
| PATCH | `/lab/samples/:id/receive`, `/lab/samples/:id/reject` | `lab:enter_results` | Réception, rejet d'un échantillon |
| POST | `/lab/requests/:id/results` | `lab:enter_results` | Saisie des résultats (alertes calculées) |
| POST | `/lab/requests/:id/validate` | `lab:validate` | Validation biologique |
| POST | `/lab/results/:id/correct` | `lab:enter_results` | Corriger un résultat validé |
| PATCH | `/lab/requests/:id/cancel` | prescripteur ou laboratoire | Annuler une demande |
| GET | `/lab/patients/:patientId/history?testCode=` | `lab:read` | Évolution d'une analyse (courbe) |
| GET | `/imaging/requests?status=&scheduledOn=&modality=&mine=` | `imaging:read` | Liste de travail de l'imagerie |
| GET | `/imaging/requests/:id` | `imaging:read` | Détail et compte rendu |
| PATCH | `/imaging/requests/:id/schedule`, `/perform` | `imaging:perform` | Planifier (SMS au patient), réaliser |
| PUT | `/imaging/requests/:id/report` | `imaging:report` | Compte rendu : brouillon puis définitif (`final: true`) |
| PATCH | `/imaging/requests/:id/cancel` | prescripteur ou imagerie | Annuler un examen non réalisé |
| GET | `/pharmacy/prescriptions?q=&patientId=&scope=` | `pharmacy:dispense` | Ordonnances à servir |
| GET | `/pharmacy/prescriptions/:id` | `pharmacy:dispense` | Reste à servir, stock, lots proposés, substituts |
| POST | `/pharmacy/dispensations` | `pharmacy:dispense` | Préparer (mise de côté) ou délivrer tout de suite (`deliverNow`) ; vente libre |
| POST | `/pharmacy/dispensations/:id/deliver` | `pharmacy:dispense` | Remise au patient : sortie de stock par lot |
| PATCH | `/pharmacy/dispensations/:id/cancel` | `pharmacy:dispense` | Annuler une délivrance préparée |
| POST | `/pharmacy/dispensations/:id/returns` | `pharmacy:dispense` | Retour de médicaments par le patient |
| GET | `/pharmacy/dispensations`, `/pharmacy/dispensations/:id` | `pharmacy:read` | Historique, détail avec étiquettes |
| GET | `/pharmacy/stock?q=&filter=` | `pharmacy:read` | État du stock par médicament |
| GET | `/pharmacy/stock/alerts` | `pharmacy:read` | Ruptures, seuils, péremptions |
| GET | `/pharmacy/drugs/:id/batches` | `pharmacy:read` | Lots (ordre de sortie) et mouvements |
| GET | `/pharmacy/suppliers` | `pharmacy:read` | Fournisseurs |
| POST | `/pharmacy/receipts` | `pharmacy:stock_manage` | Réception d'une livraison |
| POST | `/pharmacy/batches/:id/adjust` | `pharmacy:stock_manage` | Perte, destruction, retour fournisseur, écart d'inventaire |
| PATCH | `/pharmacy/batches/:id/quarantine` | `pharmacy:stock_manage` | Bloquer / débloquer un lot |
| GET | `/billing/patients/:patientId/billable` | `billing:read` | Prestations non facturées du patient |
| GET | `/billing/acts` | `billing:read` | Tarif des actes |
| POST | `/billing/invoices` | `billing:create` | Créer et émettre une facture (part assurance calculée) |
| GET | `/billing/invoices?unpaid=&patientId=&q=` | `billing:read` | Factures |
| GET | `/billing/invoices/:id` | `billing:read` | Détail, paiements, reste à payer |
| PATCH | `/billing/invoices/:id/discount` | `billing:discount` | Remise avant paiement (responsable financier) |
| PATCH | `/billing/invoices/:id/cancel` | `billing:create` | Annuler une facture sans paiement |
| POST | `/billing/invoices/:id/payments` | `billing:pay` | Encaisser (en-tête `Idempotency-Key` obligatoire) |
| POST | `/billing/payments/:id/refund` | `billing:refund` | Rembourser (responsable financier) |
| POST | `/billing/cash-sessions/open`, GET `/billing/cash-sessions/current` | `billing:pay` | Ouvrir ma caisse, état de ma caisse |
| POST | `/billing/cash-sessions/:id/close` | `billing:cash_close` | Clôturer ma caisse |
| PATCH | `/billing/cash-sessions/:id/validate` | `billing:cash_validate` | Valider une clôture |
| GET | `/billing/cash-sessions`, `/billing/cash-sessions/:id` | `billing:read` | Sessions de caisse |
| GET | `/billing/reports/daily?date=` | `billing:read` | Recettes du jour |
| GET | `/hospital/beds?departmentCode=` | `hospital:read` | Plan des lits et taux d'occupation |
| PATCH | `/hospital/beds/:id/status` | accueil ou soignants | Lit nettoyé, en réparation, hors service |
| POST | `/hospital/stays` | `hospital:request` | Demande d'hospitalisation (médecin) |
| GET | `/hospital/stays?status=&mine=&departmentCode=` | `hospital:read` | Hospitalisés et demandes (jour, alertes, retards) |
| GET | `/hospital/stays/:id` | `hospital:read` | Dossier du séjour |
| POST | `/hospital/stays/:id/admit` | `hospital:admit` | Admission dans un lit libre |
| POST | `/hospital/stays/:id/transfer` | `hospital:transfer` | Changement de lit |
| POST | `/hospital/stays/:id/discharge` | `hospital:discharge` | Sortie, lettre de sortie, facture émise |
| PATCH | `/hospital/stays/:id/cancel` | demandeur ou accueil | Annuler une demande |
| GET | `/hospital/stays/:id/bill` | `billing:read` | Facture du séjour à jour |
| POST | `/hospital/stays/:id/prescriptions` | `prescriptions:create` | Ordonnance hospitalière → plan d'administration |
| GET | `/hospital/stays/:id/mar?date=` | `nursing:read` | Plan d'administration du jour |
| POST | `/hospital/stays/:id/prn` | `nursing:administer` | Médicament « si besoin » |
| POST | `/hospital/stays/:id/care-plan` | soignants, médecins | Ajouter un soin au plan |
| POST | `/hospital/stays/:id/nursing-acts` | `nursing:write` | Soin réalisé |
| POST | `/hospital/stays/:id/notes` | `nursing:write` | Transmission, incident, alerte |
| GET | `/hospital/alerts?mine=` | `hospital:read` | Signalements à prendre en compte |
| GET | `/nursing/rounds?hours=&departmentCode=` | `nursing:read` | Tournée : prises en retard et à venir |
| POST | `/nursing/administrations/:id/give` | `nursing:administer` | Prise donnée (bon patient, bon médicament) |
| POST | `/nursing/administrations/:id/not-given` | `nursing:administer` | Prise non donnée (motif) |
| PATCH | `/nursing/care-plan/:id/stop` | soignants, médecins | Arrêter un soin |
| PATCH | `/nursing/notes/:id/acknowledge` | `hospital:discharge` | Le médecin prend connaissance d'un signalement |
| GET | `/reports/overview?from=&to=&compare=` | direction (selon droits) | Synthèse : KPI comparés à la période précédente |
| GET | `/reports/clinical` | `reports:clinical` | Activité : consultations, médecins, diagnostics, RDV, attente, labo, imagerie, hospitalisation |
| GET | `/reports/finance` | `reports:finance` | Recettes, moyens de paiement, prestations, assurances, impayés, caisses |
| GET | `/reports/pharmacy` | `reports:pharmacy` | Délivrances, médicaments les plus sortis, pertes, valeur du stock, à commander |
| GET | `/reports/me` | `reports:own` | Statistiques du médecin connecté |
| GET | `/reports/export/:dataset?format=xlsx\|csv` | `reports:export` | Exports : dashboard, consultations, invoices, payments, dispensations, stock-movements, stock |
| GET / POST | `/admin/users` | `admin:users` | Comptes du personnel ; création avec mot de passe provisoire |
| GET / PATCH | `/admin/users/:id` | `admin:users` | Détail (sessions, connexions), modification |
| PUT | `/admin/users/:id/roles` | `admin:users` | Remplacer les rôles |
| POST | `/admin/users/:id/disable`, `/enable`, `/unlock`, `/reset-password`, `/revoke-sessions` | `admin:users` | Désactiver, réactiver, déverrouiller, réinitialiser, fermer les sessions |
| GET | `/admin/roles`, `/admin/permissions` | `admin:roles` | Rôles et catalogue des permissions |
| POST / DELETE | `/admin/roles`, `/admin/roles/:code` | `admin:roles` | Rôle personnalisé |
| PUT | `/admin/roles/:code/permissions` | `admin:roles` | Permissions d'un rôle |
| GET / PUT | `/admin/settings`, `/admin/settings/:key` | `admin:settings` | Réglages (valeurs contrôlées) |
| GET / POST / PATCH | `/admin/acts`, `/admin/drugs`, `/admin/insurers` | `admin:settings` | Tarifs, médicaments, assurances |
| GET / POST / PATCH | `/admin/rooms`, `/admin/rooms/:id/beds` | `admin:settings` | Chambres et lits |
| GET / PATCH | `/admin/lab-tests`, `/admin/imaging-exams` | `admin:settings` | Prix, délais, consignes |
| GET | `/audit/logs`, `/audit/logs/:id`, `/audit/logs/export` | `audit:read` | Journal d'audit : recherche, détail, export |
| GET | `/audit/patients/:patientId` | `audit:read` | Qui a consulté ou modifié le dossier d'un patient |
| GET | `/audit/users/:userId`, `/audit/security` | `audit:read` | Activité d'un compte ; échecs de connexion, accès refusés, exports |
| GET | `/audit/seals` · POST `/audit/seals` | `audit:read` | Sceaux du journal (automatiques toutes les 10 min) ; sceller tout de suite |
| GET | `/audit/verify` | `audit:read` | Vérifier que le journal n'a pas été altéré, même directement en base |
| POST | `/documents` (multipart : `file`, `category`, `patientId`…) | `documents:upload` | Déposer un PDF ou une image (chiffré, type vérifié, 10 Mo max) |
| GET | `/documents?patientId=` ou `?ownerType=&ownerId=` | `documents:read` | Documents d'un dossier ou d'un élément |
| GET | `/documents/:id`, `/documents/:id/download` | `documents:read` | Informations ; téléchargement (accès tracé, en-tête `X-Access-Purpose`) |
| DELETE | `/documents/:id` | `documents:upload` | Retirer (auteur le jour même ou administrateur) ; le fichier est conservé |
| GET | `/documents/print/:kind/:id?archive=true` | selon le document | PDF officiel : `prescription`, `certificate`, `lab-results`, `imaging-report`, `discharge-letter`, `invoice`, `receipt` ; `archive=true` le classe aussi dans le dossier |
| GET / POST | `/patients/:id/consents` | `patients:read` / `patients:update` | Consentements : état par type, historique ; accord ou refus |
| POST | `/patients/:id/consents/:consentId/revoke` | `patients:update` | Retrait d'un consentement |
| GET | `/procurement/suggestions?supplierId=` | achats, stock ou validation | À commander : ruptures, stock épuisé avant la livraison, sous le point de commande |
| GET / POST / PATCH | `/procurement/suppliers`, `/procurement/suppliers/:id` | lecture / `pharmacy:order` | Fournisseurs : délai habituel, délai de livraison constaté |
| GET / POST | `/procurement/orders` | lecture / `pharmacy:order` | Commandes fournisseurs ; brouillon depuis les propositions (`fromSuggestions`) |
| GET / PATCH | `/procurement/orders/:id` | lecture / `pharmacy:order` | Détail (reste à recevoir, livraisons) ; modifier un brouillon |
| POST | `/procurement/orders/:id/approve` | `procurement:approve` | Validation du responsable financier (obligatoire au-dessus du seuil) |
| POST | `/procurement/orders/:id/send` | `pharmacy:order` | Envoyer ; option : bon de commande PDF par e-mail au fournisseur |
| POST | `/procurement/orders/:id/receive` | `pharmacy:stock_manage` | Réception (complète ou partielle) : lots et entrées de stock |
| POST | `/procurement/orders/:id/close`, `/cancel` | `pharmacy:order` | Clôturer sans le reste ; annuler une commande non livrée |
| GET / POST | `/procurement/inventories` | `pharmacy:inventory` | Inventaires ; ouvrir (tout le stock ou quelques médicaments) |
| GET | `/procurement/inventories/:id`, `/:id/sheet?blind=` | `pharmacy:inventory` | Avancement et écarts ; feuille de comptage Excel |
| PUT | `/procurement/inventories/:id/counts` | `pharmacy:inventory` | Saisie des quantités comptées |
| POST | `/procurement/inventories/:id/validate`, `/cancel` | pharmacien (financier au-delà du seuil) | Valider : écarts en mouvements de stock ; annuler |
| GET | `/search?q=` | connecté (filtré selon les droits) | Recherche globale : patients (sans accents, fautes tolérées), téléphone, CIN, n° de dossier ou de document (`FAC-2026-001781` ou `1781`), médicaments, personnel |
| GET | `/notifications?status=&channel=&patientId=&q=` | `notifications:manage` | SMS et e-mails aux patients : en attente, envoyés, en échec |
| GET | `/notifications/:id` | `notifications:manage` | Détail : texte exact, nombre de SMS facturés, opérateur, consentement |
| POST | `/notifications/:id/retry`, `/notifications/:id/cancel` | `notifications:manage` | Relancer un échec, annuler un message en attente |
| GET | `/notifications/stats?month=` | `notifications:manage` | Envoyés, échecs, SMS facturés, coût estimé, par opérateur et par modèle |
| POST | `/notifications/dispatch?ignoreQuietHours=` | `notifications:manage` | Envoyer tout de suite (sinon automatique toutes les 30 s) |
| POST | `/notifications/test` | `notifications:manage` | Envoi de test vers votre numéro ou votre adresse |
| GET / PUT | `/notifications/templates`, `/notifications/templates/:code/:channel/:language` | `admin:settings` | Modèles des messages (français, malgache), variables contrôlées |
| POST | `/notifications/templates/preview` | `admin:settings` | Aperçu : texte final, nombre de SMS, e-mail mis en page |
| POST | `/notifications/webhooks/sms` | publique (secret) | Accusés de réception de l'opérateur |
| GET | `/notifications/mine?unread=` | connecté | Mes messages : résultat critique, résultats disponibles… |
| PATCH | `/notifications/:id/read` | connecté | Marquer un message comme lu |

**Format des erreurs** (toujours le même, en français) :

```json
{ "statusCode": 409, "error": "Conflict", "code": "UNIQUE_VIOLATION",
  "message": "Un autre patient possède déjà ce numéro de CIN",
  "requestId": "6d07f006-…" }
```

**Création de patient** : le patient est **toujours créé**, même s'il ressemble à un autre (seul l'identifiant les distingue). Les patients ressemblants sont renvoyés dans `possibleDuplicates`, à titre d'information. Seul un **numéro de CIN** déjà attribué à un autre patient est refusé.

---

## 7. Organisation du code

```
backend/
├── prisma/schema.prisma        modèle de données (généré depuis la base, voir plus bas)
├── scripts/set-password.mjs    activation des comptes
└── src/
    ├── main.ts                 démarrage : sécurité, CORS, validation, Swagger
    ├── app.module.ts           assemblage des modules
    ├── config/env.ts           lecture et contrôle du fichier .env
    ├── prisma/                 connexion à PostgreSQL ; withAudit() pour les écritures
    ├── audit/                  journal des lectures, connexions et refus d'accès
    ├── notifications/          SMS et e-mails aux patients : préparation, envoi (dispatcher.service.ts),
    │                           passerelles (gateways/), consentement (consent.ts), supervision ; messages internes
    ├── search/                 recherche globale
    ├── procurement/            fournisseurs, commandes (orders.service.ts), inventaires (inventories.service.ts)
    ├── practitioners/          agendas : horaires, absences, créneaux libres
    ├── appointments/           rendez-vous et liste d'attente
    ├── queue/                  file d'attente et écran de salle
    ├── consultations/          consultation, diagnostics, certificats, demandes d'examens
    ├── prescriptions/          ordonnances et contrôle allergies / interactions
    ├── catalog/                CIM-10, médicaments, analyses, examens d'imagerie
    ├── laboratory/             prélèvements, résultats, validation, normes (reference.ts)
    ├── imaging/                planification, réalisation, comptes rendus
    ├── pharmacy/               délivrance, choix des lots (stock-picker.ts), stock, réceptions
    ├── billing/                factures (invoice-builder.ts), paiements, caisses, rapport du jour
    ├── hospitalization/        lits, séjours, facture du séjour (stay-bill.ts), soins et administrations
    ├── reports/                tableaux de bord (period.ts), exports Excel / CSV (spreadsheet.ts)
    ├── admin/                  comptes, rôles, réglages (settings-registry.ts), référentiels, journal d'audit et sceaux (audit-seal.service.ts)
    ├── documents/              fichiers chiffrés (storage.ts), PDF officiels (pdf.service.ts), consentements (consents.ts)
    ├── common/                 décorateurs (@Public, @Permissions…), pagination, erreurs
    ├── auth/                   connexion, jetons, gardes d'accès
    └── patients/               module Patients (dto, service, contrôleur)
```

Chaque module métier suit le même modèle :

- `dto.ts` : la forme des données reçues et leurs règles de validation ;
- `*.service.ts` : la logique métier et l'accès à la base ;
- `*.controller.ts` : les routes, avec leur permission.

**Deux règles à respecter pour les prochains modules :**

1. Chaque route déclare sa permission : `@Permissions('consultations:create')`.
2. Chaque écriture de donnée sensible passe par `this.prisma.withAudit(tx => …)`. Les triggers d'audit de la base savent alors qui a fait la modification.

---

## 8. Le schéma Prisma

La structure de la base est définie par `schema_mahavelogno.sql`. Le fichier `prisma/schema.prisma` est **généré à partir de la base** avec des noms adaptés à TypeScript (`Patient`, `patientNo`…).

**Ne lancez pas** `prisma migrate` ni `prisma db pull` : ils renommeraient les modèles et le code ne compilerait plus. Si la base évolue, il faut regénérer le fichier avec `tools/gen_prisma_schema.py`.

---

## 9. Parcours type : du rendez-vous à la sortie d'hospitalisation

1. **Accueil** : `GET /practitioners` → choisir un médecin ; `GET /practitioners/{id}/availability` → choisir un créneau libre ;
   `POST /appointments` avec `patientId`, `staffId`, `date`, `time`, `channel`.
2. **Le jour du RDV, à l'arrivée** : `POST /appointments/{id}/check-in` → le patient reçoit un numéro (ex. `C-004`).
   Sans rendez-vous : `POST /queue/tickets`.
3. **Médecin** : `POST /queue/call-next` → le numéro s'affiche sur l'écran de la salle (`GET /queue/display`).
4. **Consultation** : `POST /consultations` avec `patientId` et `queueTicketId` → le ticket passe « en consultation »,
   le motif est repris du RDV, les allergies du patient sont affichées.
5. Saisie (`PATCH`), constantes, diagnostics (`GET /icd10?q=palu` pour trouver le code), ordonnance, examens, certificat.
6. `POST /consultations/{id}/close` → ticket terminé, RDV « Honoré ». Ensuite, seuls les **compléments** sont possibles
   (et, le jour même, un certificat ou une demande d'examen oubliée).

**Ordonnances, contrôle de sécurité** : allergie du patient ou association contre-indiquée → **refus (422)** avec la liste des alertes ;
le médecin peut passer outre en ajoutant `overrideReason` (10 caractères minimum), qui est tracé sur la ligne.
Interaction modérée, double traitement : avertissement dans `alerts`, l'ordonnance est créée. Rupture de stock : simple information.

Les lettres des tickets : **A** médecine générale, **P** pédiatrie, **G** gynécologie, **C** cardiologie, **U** urgence vitale.
L'ordre d'appel : urgence vitale, urgente, prioritaire (enfant de moins de 5 ans, personne de 70 ans et plus), normale ; puis l'heure d'arrivée.

**Laboratoire** :
1. L'infirmière ou le laboratoire enregistre les prélèvements (`POST /lab/requests/{id}/samples`) → une étiquette par tube.
2. Le laboratoire réceptionne chaque tube (`PATCH /lab/samples/{id}/receive`), ou le rejette s'il n'est pas conforme.
3. Saisie (`POST /lab/requests/{id}/results`) : les normes du patient (sexe, âge) sont recopiées et l'alerte calculée
   (Normal, Bas, Élevé, CRITIQUE, Anormal). Pour un bilan (NFS), on saisit ses composants (NFS-HB, NFS-GB, NFS-PLQ).
4. Validation par le biologiste (`POST /lab/requests/{id}/validate`) — **une autre personne que celle qui a saisi**
   (paramètre `lab.validator_must_differ` de la table `settings`, à mettre à `false` s'il n'y a qu'une personne).
   Résultat critique : message immédiat au médecin. Demande terminée : SMS au patient.
5. Le médecin ne voit que les résultats **validés** (consultation, dossier médical, `GET /lab/requests?mine=true`).
   Un résultat validé faux se corrige (`POST /lab/results/{id}/correct`) : l'ancien est conservé, le médecin est prévenu.

Les normes de démonstration ne couvrent que l'**adulte** : pour un enfant, aucune alerte n'est calculée tant que
la table `lab_reference_ranges` n'a pas les normes pédiatriques.

**Imagerie** : planifier (SMS au patient avec les consignes), réaliser, rédiger le compte rendu en brouillon, puis le rendre
définitif (`final: true`) : le médecin est prévenu, le patient reçoit un SMS, le compte rendu ne peut plus être modifié.

**Pharmacie** :
1. `GET /pharmacy/prescriptions?q=nom` → l'ordonnance du patient ; `GET /pharmacy/prescriptions/{id}` montre le reste à servir,
   le stock et les lots proposés.
2. `POST /pharmacy/dispensations` avec `prescriptionId` → les lots sont choisis automatiquement : **le lot qui expire le premier
   sort en premier** (règle FEFO), sur plusieurs lots si besoin. Le stock est **mis de côté** (24 h, paramètre
   `pharmacy.reservation_hours`) : il n'est plus proposé à un autre patient, mais ne sort pas encore.
3. `POST /pharmacy/dispensations/{id}/deliver` → remise au patient : un mouvement de sortie par lot, l'ordonnance passe à
   « servie en partie » ou « entièrement servie ». Avec `deliverNow: true`, les étapes 2 et 3 se font d'un coup.

Contrôles : ordonnance expirée ou déjà servie, quantité supérieure au reste, stock insuffisant, lot bloqué ou périmé,
allergie et interactions (une alerte déjà justifiée par le médecin n'est pas redemandée), substitution seulement si le médecin
l'autorise et par un médicament de même DCI et même dosage. Vente libre : seulement les médicaments sans ordonnance.

**Caisse** :
1. La caissière ouvre sa caisse le matin (`POST /billing/cash-sessions/open`, avec le fond de caisse).
2. `GET /billing/patients/{id}/billable` → ce qui reste à facturer : consultations (au tarif de la spécialité du médecin),
   analyses, imagerie, certificats. `POST /billing/invoices` → facture émise, prix figés, **part de l'assurance** calculée
   (prise en charge du patient, plafonnée). Une prestation ne peut pas être facturée deux fois.
3. `POST /billing/invoices/{id}/payments` : espèces (monnaie rendue calculée), MVola, Orange Money, Airtel Money, carte, chèque,
   virement ; paiements partiels possibles. Mobile money : le numéro doit correspondre à l'opérateur (MVola 034/038, Orange
   032/037, Airtel 033) et la référence de transaction reçue par SMS est obligatoire (une même référence n'est acceptée qu'une fois).
   L'en-tête **Idempotency-Key** (un identifiant unique par encaissement, par exemple un UUID) empêche un double encaissement
   si la requête est renvoyée. Dans Swagger, mettez une valeur nouvelle à chaque essai.
4. Le soir : `POST /billing/cash-sessions/{id}/close` avec les espèces comptées. Au-delà de 1 000 Ar d'écart
   (paramètre `billing.cash_difference_tolerance`), une explication est exigée. Le responsable financier valide la clôture.

Remise : accordée par le responsable financier sur une facture pas encore payée. Annulation : seulement sans paiement ;
sinon remboursement d'abord.

**Pharmacie et caisse** (paramètre `pharmacy.payment_before_dispensing`, activé) : à la préparation, la pharmacie émet la
facture des médicaments et la délivrance passe « en attente de paiement ». Le patient paie à la caisse ; la délivrance passe
alors « à remettre » et le pharmacien reçoit un message. La remise avant paiement est refusée. Si le paiement est remboursé,
la délivrance attend de nouveau le paiement. Pour annuler une délivrance payée, il faut d'abord rembourser.

**Hospitalisation** :
1. Le médecin demande l'hospitalisation (`POST /hospital/stays`) ; l'accueil admet le patient dans un lit libre
   (`POST /hospital/stays/{id}/admit`) : la facture du séjour est ouverte en brouillon.
2. Le médecin prescrit dans le service (`POST /hospital/stays/{id}/prescriptions`, avec `timesPerDay` pour chaque médicament,
   ou `isPrn` pour « si besoin ») : les prises sont planifiées aux heures du service (1 prise : 08:00 ; 2 : 08:00 et 20:00 ;
   3 : 08:00, 14:00, 20:00 ; paramètre `hospital.administration_times`). Sans durée, 3 jours (à renouveler).
   Ces ordonnances ne passent pas par le comptoir de la pharmacie.
3. L'infirmière suit sa tournée (`GET /nursing/rounds`) et trace chaque prise (`…/give`) : au plus tôt 1 h avant l'heure
   prévue ; si le bracelet ou la boîte sont scannés, le patient et le médicament sont vérifiés ; l'unité est sortie du stock.
   Une prise non donnée est tracée avec son motif ; un refus prévient le médecin.
4. Soins du plan, actes réalisés (facturables : pansement, injection, perfusion), transmissions ; une alerte ou un incident
   prévient le médecin, qui en prend connaissance (`…/acknowledge`). Les constantes se saisissent comme d'habitude
   (`POST /patients/{id}/vitals`) et sont rattachées au séjour.
5. Sortie (`POST /hospital/stays/{id}/discharge`) : lettre de sortie, lit « à nettoyer », soins clos, prises à venir annulées,
   ordonnances du séjour closes, **facture du séjour émise** et payable à la caisse.

Facture du séjour : chaque jour entamé compte, sauf le jour de sortie (minimum 1 jour), au tarif de la chambre occupée le soir ;
plus les soins facturables, les médicaments administrés et les examens demandés pendant le séjour.

**Tableaux de bord et exports** :
- Période `from` / `to` (AAAA-MM-JJ, 366 jours au plus) ; par défaut, du 1er du mois à aujourd'hui. Chaque indicateur est
  comparé à la période précédente de même durée (`value`, `previous`, `changePct`) ; `compare=false` pour s'en passer.
- Les chiffres sont calculés à la demande à partir des données (rien à resynchroniser) ; les journées sont celles de Madagascar.
- Chacun voit ce que ses droits permettent : la direction tout, le responsable financier les finances, le pharmacien
  la pharmacie, le médecin ses propres statistiques.
- Exports : Excel (.xlsx, colonnes en Ariary, filtres, en-tête figé) ou CSV (séparateur « ; », pour Excel en français).
  `dashboard` produit un classeur d'une feuille par thème. Chaque export est inscrit au journal d'audit (en-tête
  `X-Access-Purpose` pour en préciser la finalité). Dans Swagger, le fichier se télécharge avec « Download file ».

**Administration et audit** :
- Un compte est créé avec un **mot de passe provisoire** affiché une seule fois, à changer à la première connexion.
  Un compte n'est jamais supprimé (traçabilité) : il est désactivé, et sa fiche disparaît des agendas.
- Toute modification de droits (rôles d'un compte, permissions d'un rôle, désactivation, réinitialisation) **ferme
  aussitôt les sessions** concernées : chaque requête vérifie que la session est toujours ouverte (cache de 5 secondes).
- Garde-fous : on ne peut ni se désactiver, ni retirer son propre rôle d'administrateur, ni désactiver le dernier
  administrateur ; le rôle administrateur garde toujours `admin:users`, `admin:roles` et `audit:read`.
- Réglages : seuls ceux de `src/admin/settings-registry.ts` sont modifiables, avec contrôle de la valeur.
- Journal d'audit : non modifiable (même en base). Chaque modification montre l'ancienne et la nouvelle valeur ; aucun mot
  de passe n'y figure. Consulter le journal est lui-même tracé. Par défaut, la recherche porte sur les 7 derniers jours.

**Stock** : toute variation passe par un mouvement daté et signé (`stock_movements`, non modifiable). Disponible = en stock
− mis de côté, sans les lots périmés ou bloqués.

**SMS** : ils sont préparés dans la table `notifications` (statut `queued`) mais **pas encore envoyés** :
le branchement à un opérateur SMS viendra plus tard.

## 10. Mises à jour de la base

Quand une nouvelle version de l'API demande une modification de la base, un fichier est fourni dans
`database/migrations/`. Exécutez-le une fois dans pgAdmin (Query Tool, F5). Chaque fichier peut être relancé sans risque.

| Fichier | Contenu |
|---|---|
| `002_audit_rendez_vous.sql` | Audit des rendez-vous, agendas, file d'attente ; rappel SMS en malgache |
| `003_audit_consultation.sql` | Audit des lignes d'ordonnance, demandes d'analyses et d'imagerie, compléments |
| `004_laboratoire_imagerie.sql` | Audit des échantillons, règle de validation, SMS d'imagerie et de résultats ; compte radiologue de démo |
| `005_pharmacie.sql` | Mise de côté liée à la délivrance (nouvelle colonne), audit des délivrances et des lots — **puis `npx prisma generate`** |
| `006_caisse.sql` | Audit des lignes de facture, paiement avant remise des médicaments, écart de caisse toléré |
| `007_hospitalisation.sql` | Audit des lits, affectations, soins et transmissions ; heures d'administration |
| `008_administration.sql` | Audit des réglages, rôles, fiches du personnel, assurances, chambres, catalogues ; index du journal |
| `009_documents_audit.sql` | Audit des documents ; sceaux du journal d'audit (empreintes SHA-256 chaînées, ajout seul) |
| `010_notifications_recherche.sql` | Suivi d'envoi des messages, modèles d'e-mails, réglages, permission de supervision, index de recherche — **puis `npx prisma generate`** |

| `011_approvisionnement.sql` | Délais fournisseurs, inventaires numérotés, validation des achats, réglages, e-mail du bon de commande, audit — **puis `npx prisma generate`** |

| `012_double_authentification.sql` | Double authentification : colonnes, codes de secours, réglage, aucun secret dans le journal — **puis `npx prisma generate`** |

### Double authentification

1. Ajoutez `MFA_ENCRYPTION_KEY` dans `.env` (voir `.env.example`) et redémarrez.
2. Chaque utilisateur : `POST /auth/mfa/setup` → scanner le QR code avec Google Authenticator, Microsoft Authenticator ou FreeOTP ;
   `POST /auth/mfa/enable` avec le code affiché et son mot de passe → **10 codes de secours à imprimer** (affichés une seule fois).
3. Ensuite, `POST /auth/login` renvoie `mfaRequired` et un `mfaToken` (5 minutes) : on termine avec `POST /auth/mfa/verify`
   et le code de l'application, ou un code de secours si le téléphone est perdu.

Sécurité : secret chiffré, jamais dans le journal ; un code ne sert qu'une fois ; 5 codes faux verrouillent le compte ;
activer la double authentification ferme les autres sessions. Téléphone perdu et plus de codes : l'administrateur réinitialise
(`POST /admin/users/:id/mfa/reset`, motif obligatoire), l'utilisateur la réactive.

**Obligatoire pour les rôles sensibles** (direction, finance, administrateur, médecins, biologistes : colonne `roles.requires_mfa`)
quand le réglage `security.mfa_enforced` vaut `true`. Il vaut `false` par défaut pour ne pas gêner le développement :
**à activer avant la mise en service.** Les comptes concernés qui ne l'ont pas encore activée ne peuvent alors qu'aller à l'activation.

### Approvisionnement

1. **Proposer** : `GET /procurement/suggestions` calcule, pour chaque médicament, la consommation des 90 derniers jours,
   le stock utilisable, ce qui est déjà commandé (ou en brouillon) et le délai du fournisseur. La quantité proposée
   couvre 60 jours (`procurement.coverage_days`).
2. **Préparer** : `POST /procurement/orders` avec `fromSuggestions: true` (ou des lignes choisies) → brouillon `CMD-…`.
3. **Valider** : au-dessus de 1 000 000 Ar (`procurement.approval_threshold`), le responsable financier valide,
   et ce doit être une autre personne que celle qui a préparé la commande. Modifier les lignes annule la validation.
4. **Envoyer** : `POST …/send` (option `emailSupplier: true` : bon de commande PDF par e-mail).
5. **Réceptionner** : `POST …/receive` avec le n° du bon de livraison, puis pour chaque article le lot, la péremption
   et la quantité (plusieurs lots possibles pour un article). Livraison partielle acceptée, surplus refusé ;
   alerte si le lot expire dans moins de 6 mois ou si le prix facturé dépasse de plus de 10 % le prix commandé.
6. **Clôturer** une commande reçue en partie si le reste ne viendra pas.

**Inventaire** : ouvrir (`POST /procurement/inventories`), imprimer la feuille de comptage (sans les quantités attendues
par défaut, pour un comptage honnête), saisir les quantités, valider. Chaque écart devient un mouvement « écart d'inventaire »
expliqué. Les délivrances continuent pendant l'inventaire : l'écart est calculé au moment du comptage de chaque lot.
Au-delà de 200 000 Ar d'écarts (`inventory.approval_threshold`), seul le responsable financier peut valider.

### Messages aux patients (SMS et e-mails)

Par défaut, tout fonctionne en **simulation** : rien ne part et rien n'est facturé, mais tout le reste est réel
(file d'envoi, nouveaux essais, heures de silence, consentements, statuts). Pour voir ce qui « serait parti » :

- dans Swagger : `GET /notifications` et `GET /notifications/stats` ;
- sur le disque : `storage/outbox/sms-AAAA-MM-JJ.log` pour les SMS, `storage/outbox/mail/AAAA-MM-JJ/` pour les e-mails
  (fichiers `.eml` : double-clic dans le Finder, ils s'ouvrent dans Mail avec leur pièce jointe).

**Règles appliquées automatiquement :**

- SMS envoyés sauf refus ou retrait du patient ; e-mails seulement avec son accord (`email_contact`).
  Un refus ou un retrait annule aussitôt les messages encore en attente sur ce canal.
- Jamais de contenu médical : seulement « vos résultats sont disponibles ». Le reçu de paiement peut partir en PDF par e-mail.
- Heures de silence (20 h – 7 h par défaut) ; nouvel essai en cas de panne (1 min, 5 min, 30 min, 2 h, 4 h), puis « échec » ;
  un message en retard de plus de 24 h est abandonné ; plafond journalier de SMS.
- Les caractères qui doublent le prix d'un SMS (ê, ô, ç, ’…) sont remplacés ; é, è, à, ù sont gardés (gratuits).

Les réglages (`notifications.quiet_hours`, `notifications.max_attempts`, `sms.strip_accents`, `sms.daily_limit`, `sms.unit_cost`)
se modifient avec `PUT /admin/settings/:key`.

**Passer en envoi réel (plus tard)** : renseigner dans `.env` la partie « Messages aux patients »
(`SMS_DRIVER=orange` avec les identifiants Orange Developer, ou `SMS_DRIVER=http` pour un autre opérateur ;
`MAIL_DRIVER=smtp` avec le serveur d'envoi), redémarrer, puis faire un `POST /notifications/test` vers votre propre numéro.

### Documents : la clé de chiffrement

Les fichiers déposés et les PDF classés sont **chiffrés (AES-256-GCM)** avant d'être écrits sur le disque
(dossier `storage/`) ou sur un stockage S3 / MinIO. Il faut une clé dans `.env` :

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Copiez le résultat dans `.env` : `DOCUMENTS_ENCRYPTION_KEY=…`.
**Conservez une copie de cette clé en lieu sûr (hors du serveur)** : sans elle, les documents sont illisibles,
et une nouvelle clé ne permet pas de relire les anciens. Ne la changez jamais une fois des documents déposés.
Sauvegardez aussi le dossier `storage/` avec la base.

### Journal d'audit scellé

Toutes les 10 minutes, l'API scelle les nouvelles traces du journal : une empreinte calculée sur leur contenu,
qui reprend l'empreinte du sceau précédent. `GET /audit/verify` recalcule tout et indique le premier sceau cassé
si une trace a été modifiée ou supprimée, même directement dans la base. Pour une preuve opposable, notez
régulièrement `latestSealHash` (renvoyé par `GET /audit/seals`) dans un registre hors du serveur.

Quand une mise à jour ajoute une colonne, le fichier `prisma/schema.prisma` est fourni avec, et il faut relancer
`npx prisma generate` (dans le dossier `backend`) avant de redémarrer l'API.

## 11. En cas de problème (macOS)

| Message | Solution |
|---|---|
| `command not found: node` ou `npm` | Node.js n'est pas installé, ou le Terminal a été ouvert avant l'installation : fermez-le (Cmd + Q) et rouvrez-le |
| `Cannot read properties of null (reading 'edgesOut')` | npm trop ancien : installez Node.js 24 LTS (npm 11) |
| `password authentication failed for user "postgres"` | Mot de passe incorrect dans `DATABASE_URL` (fichier `.env`) |
| `ECONNREFUSED 127.0.0.1:5432` | PostgreSQL n'est pas démarré : ouvrez pgAdmin ou Postgres.app |
| `EADDRINUSE :::3000` | L'API tourne déjà dans un autre Terminal : arrêtez-la (Ctrl + C) ou changez `PORT` dans `.env` |
| `Configuration invalide (fichier .env)` | Le message indique la ligne à corriger ; si TextEdit a enregistré en « texte enrichi », recréez le fichier avec `cp .env.example .env` |

## 12. Prochaines étapes prévues

- Interface web Angular + PrimeNG (écrans par rôle, recherche Ctrl + K, écran de salle d'attente, mode hors ligne, libellés en malgache)
