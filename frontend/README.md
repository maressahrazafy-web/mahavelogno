# Interface web — Centre Médical Mahavelogno

**Angular 21 + PrimeNG 21** (licence MIT, gratuite), en **français et en malgache** au choix de chaque utilisateur,
aux couleurs du logo : vert médical, bleu marine, rouge d'alerte (cahier des charges § 11).

## 1. Installation (macOS, une seule fois)

Prérequis : Node.js 24 LTS (déjà installé pour le backend).

```bash
cd ~/Documents/mahavelogno/frontend
npm install
```

## 2. Démarrer

1. Démarrez d'abord l'API dans un premier Terminal : `cd backend && npm run start:dev`.
2. Dans un deuxième Terminal :
   ```bash
   cd ~/Documents/mahavelogno/frontend
   npm start
   ```
3. Ouvrez **http://localhost:4200** dans Safari ou Chrome.

L'interface parle à l'API par le relais `proxy.conf.json` (`/api` → `http://localhost:3000`) : aucun réglage CORS nécessaire.

**Écran de la salle d'attente** : ouvrez **http://localhost:4200/display** sur le téléviseur (plein écran : Ctrl + Cmd + F).
Il n'affiche que les numéros, jamais les noms, alterne français et malgache et sonne à chaque nouvel appel.

## 3. Ce que contient cette version

| Écran | Adresse | Pour qui |
|---|---|---|
| Connexion, code de double authentification | `/login` | tous |
| Changement de mot de passe obligatoire | `/change-password` | tous |
| Tableau de bord selon le rôle | `/` | tous |
| Patients : recherche, création (alerte de ressemblance), fiche | `/patients`, `/patients/new`, `/patients/:id` | accueil, soignants |
| Fiche patient : résumé, dossier médical (motif tracé), constantes, allergies, consentements, documents chiffrés | `/patients/:id` | selon les droits |
| Rendez-vous : journée par praticien, prise de RDV par créneau, report, annulation, arrivée, liste d'attente | `/appointments` | accueil |
| File d'attente : en attente / appelé / en consultation, appel du suivant, orientation | `/queue` | accueil, médecins |
| Sécurité du compte : double authentification (QR code, codes de secours) | `/account/security` | tous |
| Écran de salle d'attente | `/display` | public |
| **Poste du médecin** : ma file d'attente (commencer / reprendre), consultations en cours, historique filtrable | `/consultations` | médecins |
| **Consultation** : observation (Ctrl + S), constantes, diagnostics CIM-10 avec saisie assistée, ordonnance avec contrôle des allergies et interactions (justification obligatoire si alerte bloquante), demandes d'analyses et d'imagerie, certificats et arrêts de travail, clôture, compléments après clôture | `/consultations/:id` | médecins |
| **Laboratoire** : demandes par étape (à prélever, à réceptionner, à saisir, à valider), prélèvement avec code-barres, réception ou rejet de l'échantillon, saisie des résultats, valeurs anormales et critiques en couleur, validation biologique, correction tracée | `/lab`, `/lab/:id` | laboratoire, biologiste |
| **Imagerie** : demandes par statut et modalité, planification (SMS au patient), réalisation, compte rendu en brouillon puis signé | `/imaging`, `/imaging/:id` | radiologie |
| **Pharmacie** : ordonnances à servir, préparation (lots proposés premier périmé / premier sorti, génériques, contrôle des allergies), paiement à la caisse puis remise, retours, annulation | `/pharmacy`, `/pharmacy/prescriptions/:id`, `/pharmacy/dispensations/:id` | pharmacie |
| **Stock** : niveaux, alertes de rupture et de péremption, lots, quarantaine, ajustements tracés, réception de livraison | `/pharmacy/stock` | pharmacie |
| **Approvisionnement** : propositions de commande calculées sur la consommation, bons de commande (approbation, envoi par e-mail, réceptions partielles, solde), inventaires avec écarts valorisés et feuille Excel, fournisseurs | `/procurement`, `/procurement/orders/:id`, `/procurement/inventories/:id` | pharmacie, finances |
| **Caisse** : ouverture et clôture de caisse, facturation des prestations (assurance, remise, actes), factures, encaissement espèces (monnaie à rendre), MVola, Orange Money, Airtel Money, carte, virement, chèque, reçu imprimé, remboursement, journée, validation des clôtures | `/billing`, `/billing/invoices/:id` | caisse, finances |
| **Hospitalisation** : plan des lits, demandes d'admission, admission, changement de lit, plan d'administration (donner / non donné, contrôle bracelet et médicament), tournée infirmière, plan de soins, actes, transmissions, prescriptions hospitalières, sortie et lettre de sortie | `/hospital`, `/hospital/stays/:id` | médecins, infirmiers, accueil |
| **Rapports** : synthèse de la direction, activité clinique, finances, pharmacie, activité personnelle du médecin ; comparaison avec la période précédente, graphiques avec vue tableau, exports Excel | `/reports` | direction, finances, médecins |
| **Administration** : comptes (création avec mot de passe provisoire, rôles, désactivation, déverrouillage, réinitialisation), rôles et permissions, paramètres, catalogues et tarifs, chambres et lits | `/admin` | administrateur |
| **Journal d'audit** : recherche, détail des modifications avant / après, rapport de sécurité, scellement et vérification d'intégrité, export | `/audit` | administrateur |
| **Messages SMS et e-mail** : supervision (envoyés, échecs, coût), relance ou annulation, modèles français / malgache avec aperçu et nombre de SMS, message de test | `/messages` | direction, administrateur |
| **Impression PDF** : ordonnance, certificat, résultats d'analyses, compte rendu d'imagerie (bouton « Imprimer », le PDF s'ouvre dans un nouvel onglet) | depuis chaque écran | selon les droits |

Partout :
- **Recherche globale** : Ctrl + K (Cmd + K sur Mac) ;
- **Raccourcis** : Alt + P patients, Alt + R rendez-vous, Alt + F file d'attente, Alt + D tableau de bord ;
- **Patient en cours** affiché dans la barre du haut ;
- **Déconnexion automatique** après 15 minutes sans activité ;
- le menu n'affiche que les modules autorisés pour le rôle connecté.


## 4. Mode hors connexion

L'interface est une **application installable** (icône « Installer » de Chrome ou Edge, ou « Ajouter à l'écran d'accueil » sur tablette).
Après une première visite, elle s'ouvre même si le réseau ou le serveur est coupé : la session reste ouverte et un bandeau
« Hors connexion » s'affiche.

Pendant une coupure, les **saisies sans risque** sont gardées sur le poste puis envoyées automatiquement au retour du réseau :
constantes, observation de consultation, transmissions et actes infirmiers. Un bandeau indique le nombre de saisies en attente ;
celles que le serveur refuse restent visibles pour être corrigées ou supprimées.
Les ordonnances, paiements, délivrances et administrations de médicaments exigent le réseau (heure réelle et contrôles de sécurité).

Ce mode ne fonctionne qu'avec la version de production (`npm run build`), pas avec `npm start`.

## 5. Organisation du code

```
src/app/
├── core/            API, session et jetons (auth.service.ts), intercepteur, gardes, traduction (i18n/fr.ts, i18n/mg.ts), formats Madagascar
├── layout/          menu latéral (nav.ts), barre du haut, recherche Ctrl + K
├── pages/           un dossier par module (patients, appointments, queue, display…)
├── shared/          aides communes (couleurs des statuts)
└── theme.ts         couleurs de la charte (une seule ligne à changer : BRAND)
```

**Traductions** : chaque texte est dans `core/i18n/fr.ts` et `core/i18n/mg.ts`. TypeScript refuse de compiler s'il manque
une traduction malgache. Les textes malgaches sont à faire relire par un locuteur natif avant la mise en service.

**Mise en production** : `npm run build` produit le dossier `dist/frontend/browser`, à servir par le même serveur
que l'API (ou derrière un relais qui envoie `/api` vers l'API).
