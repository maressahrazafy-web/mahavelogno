-- =====================================================================
-- CENTRE MÉDICAL MAHAVELOGNO — Base complète en un seul fichier
--
-- Contenu : structure complète (tables, index, fonctions, rôles et permissions
-- de l'application, migrations 002 à 012 incluses) + 3 mois de données de démonstration.
-- Les dates sont recalculées par rapport au jour d'importation.
--
-- Comptes : tous les utilisateurs ont le mot de passe  Clinique2026Demo
--   admin@mahavelogno.mg, direction@, dr.rakotomalala@, dr.randrianarisoa@,
--   dr.rasolofo@, dr.andrianjafy@, infirmiere@, pharmacie@, labo@,
--   biologiste@, caisse@, finance@, accueil@, radiologie@  (@mahavelogno.mg)
--   À changer dès que la base sert à autre chose qu'une démonstration.
--
-- IMPORTATION AVEC pgADMIN (PostgreSQL 16)
--   1. Clic droit sur « Databases » > Create > Database… > nom : mahavelogno > Save
--   2. Sélectionnez la base mahavelogno > Tools > Query Tool
--   3. Open File (icône dossier) > ce fichier > F5   (≈ 15 à 40 secondes)
--   4. Un tableau récapitulatif s'affiche à la fin.
--
-- IMPORTATION AVEC LE TERMINAL
--   createdb mahavelogno
--   psql -d mahavelogno -v ON_ERROR_STOP=1 -f mahavelogno_complet.sql
--
-- Tout s'exécute dans une seule transaction : en cas d'erreur, rien n'est
-- créé et la base reste vide.
-- =====================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.patients') IS NOT NULL THEN
    RAISE EXCEPTION 'La base n''est pas vide : créez une base neuve (ex. mahavelogno) puis relancez ce fichier.';
  END IF;
END $$;

-- =====================================================================
-- PARTIE 1 — STRUCTURE
-- =====================================================================
-- =====================================================================
-- CENTRE MÉDICAL MAHAVELOGNO — Système d'Information Hospitalier
-- Schéma PostgreSQL (16+) — 00 : Fondations
-- Extensions, fonctions utilitaires, numérotation des documents
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid(), digest()
CREATE EXTENSION IF NOT EXISTS citext;      -- e-mails insensibles à la casse
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- recherche floue / détection de doublons patients
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- contraintes d'exclusion (chevauchement RDV, lits)
CREATE EXTENSION IF NOT EXISTS unaccent;    -- recherche sans accents

-- ---------------------------------------------------------------------
-- Mise à jour automatique de updated_at
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------
-- Contexte applicatif : le backend NestJS exécute au début de chaque
-- transaction :  SELECT set_config('app.user_id', '<uuid>', true);
--                SELECT set_config('app.ip', '<ip>', true);
--                SELECT set_config('app.request_id', '<id>', true);
-- Ces valeurs alimentent le journal d'audit en base.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------
-- Numérotation lisible et sans trou des documents
-- (patients, factures, ordonnances, demandes labo, tickets…)
-- Exemple : next_document_no('INV', <site>) -> 'INV-2026-000123'
-- ---------------------------------------------------------------------
CREATE TABLE document_counters (
  doc_type     VARCHAR(10) NOT NULL,
  facility_id  UUID        NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  year         SMALLINT    NOT NULL,
  last_value   INTEGER     NOT NULL DEFAULT 0,
  PRIMARY KEY (doc_type, facility_id, year)
);

CREATE OR REPLACE FUNCTION next_document_no(
  p_doc_type    VARCHAR,
  p_facility_id UUID DEFAULT NULL,
  p_width       INT  DEFAULT 6
) RETURNS VARCHAR
LANGUAGE plpgsql AS $$
DECLARE
  v_year SMALLINT := EXTRACT(YEAR FROM now() AT TIME ZONE 'Indian/Antananarivo');
  v_fac  UUID     := COALESCE(p_facility_id, '00000000-0000-0000-0000-000000000000');
  v_val  INTEGER;
BEGIN
  INSERT INTO document_counters (doc_type, facility_id, year, last_value)
  VALUES (p_doc_type, v_fac, v_year, 1)
  ON CONFLICT (doc_type, facility_id, year)
  DO UPDATE SET last_value = document_counters.last_value + 1
  RETURNING last_value INTO v_val;

  RETURN p_doc_type || '-' || v_year || '-' || lpad(v_val::text, p_width, '0');
END $$;

COMMENT ON FUNCTION next_document_no IS
  'Numéro de document séquentiel par type, site et année (verrou de ligne = pas de doublon).';
-- =====================================================================
-- 01 : Administration, sécurité, RBAC, personnel, audit
-- Module NestJS : auth / admin / audit
-- =====================================================================

-- ---------------------------------------------------------------------
-- Établissements (multi-sites) et services
-- ---------------------------------------------------------------------
CREATE TABLE facilities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(20)  NOT NULL UNIQUE,
  name        VARCHAR(150) NOT NULL,
  address     TEXT,
  city        VARCHAR(100),
  phone       VARCHAR(30),
  email       CITEXT,
  is_active   BOOLEAN      NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE departments (            -- services : Médecine générale, Pédiatrie, Maternité…
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id  UUID         NOT NULL REFERENCES facilities(id),
  code         VARCHAR(20)  NOT NULL,
  name         VARCHAR(150) NOT NULL,
  is_clinical  BOOLEAN      NOT NULL DEFAULT true,
  is_active    BOOLEAN      NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (facility_id, code)
);

CREATE TABLE specialties (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code       VARCHAR(20)  NOT NULL UNIQUE,
  name       VARCHAR(150) NOT NULL,
  is_active  BOOLEAN      NOT NULL DEFAULT true
);

-- ---------------------------------------------------------------------
-- Comptes utilisateurs et authentification
-- ---------------------------------------------------------------------
CREATE TYPE user_status AS ENUM ('active', 'locked', 'disabled');

CREATE TABLE users (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email                 CITEXT       NOT NULL UNIQUE,
  phone                 VARCHAR(30),
  password_hash         TEXT         NOT NULL,            -- Argon2id
  status                user_status  NOT NULL DEFAULT 'active',
  mfa_enabled           BOOLEAN      NOT NULL DEFAULT false,
  mfa_secret_enc        BYTEA,                            -- secret TOTP chiffré par l'application
  failed_login_count    SMALLINT     NOT NULL DEFAULT 0,
  locked_until          TIMESTAMPTZ,
  must_change_password  BOOLEAN      NOT NULL DEFAULT true,
  password_changed_at   TIMESTAMPTZ,
  last_login_at         TIMESTAMPTZ,
  preferred_language    VARCHAR(5)   NOT NULL DEFAULT 'fr' CHECK (preferred_language IN ('fr', 'mg')),
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  deleted_at            TIMESTAMPTZ,
  CONSTRAINT chk_users_mfa CHECK (NOT mfa_enabled OR mfa_secret_enc IS NOT NULL)
);

CREATE TABLE roles (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code         VARCHAR(50)  NOT NULL UNIQUE,     -- ex. DOCTOR, PHARMACIST
  name         VARCHAR(100) NOT NULL,
  description  TEXT,
  requires_mfa BOOLEAN      NOT NULL DEFAULT false,
  is_system    BOOLEAN      NOT NULL DEFAULT false, -- rôle livré, non supprimable
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE permissions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code         VARCHAR(80)  NOT NULL UNIQUE,      -- ex. patients:read, pharmacy:dispense
  module       VARCHAR(40)  NOT NULL,
  description  TEXT,
  CONSTRAINT chk_permission_code CHECK (code ~ '^[a-z_]+:[a-z_*]+$')
);

CREATE TABLE role_permissions (
  role_id        UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id  UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

-- Un utilisateur peut avoir plusieurs rôles, éventuellement limités à un site
CREATE TABLE user_roles (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id      UUID NOT NULL REFERENCES roles(id),
  facility_id  UUID REFERENCES facilities(id),     -- NULL = tous les sites
  granted_by   UUID REFERENCES users(id),
  granted_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_user_roles ON user_roles
  (user_id, role_id, COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'));

-- Sessions / refresh tokens (révocation côté serveur)
CREATE TABLE user_sessions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash  TEXT        NOT NULL UNIQUE,   -- SHA-256 du refresh token, jamais le token
  user_agent          TEXT,
  ip                  INET,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at        TIMESTAMPTZ,
  expires_at          TIMESTAMPTZ NOT NULL,
  revoked_at          TIMESTAMPTZ
);
CREATE INDEX idx_sessions_user_active ON user_sessions (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------
-- Personnel (médecins, infirmiers, pharmaciens, laborantins…)
-- ---------------------------------------------------------------------
CREATE TYPE staff_type AS ENUM (
  'doctor', 'nurse', 'midwife', 'pharmacist', 'lab_technician', 'biologist',
  'radiologist', 'receptionist', 'cashier', 'finance', 'admin', 'director', 'other'
);

CREATE TABLE staff (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID UNIQUE REFERENCES users(id),     -- NULL si pas de compte
  facility_id    UUID         NOT NULL REFERENCES facilities(id),
  department_id  UUID REFERENCES departments(id),
  staff_type     staff_type   NOT NULL,
  title          VARCHAR(20),                           -- Dr, Pr…
  last_name      VARCHAR(100) NOT NULL,
  first_name     VARCHAR(100) NOT NULL,
  specialty_id   UUID REFERENCES specialties(id),
  license_no     VARCHAR(50),                           -- n° Ordre des médecins / pharmaciens
  phone          VARCHAR(30),
  signature_document_id UUID,                           -- signature scannée (ordonnances)
  is_active      BOOLEAN      NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  deleted_at     TIMESTAMPTZ
);
CREATE INDEX idx_staff_type ON staff (facility_id, staff_type) WHERE is_active;

-- ---------------------------------------------------------------------
-- Paramétrage global (clé/valeur JSON, éventuellement par site)
-- ---------------------------------------------------------------------
CREATE TABLE settings (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id  UUID REFERENCES facilities(id),   -- NULL = paramètre global
  key          VARCHAR(100) NOT NULL,
  value        JSONB        NOT NULL,
  description  TEXT,
  updated_by   UUID REFERENCES users(id),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_settings ON settings
  (COALESCE(facility_id, '00000000-0000-0000-0000-000000000000'), key);

-- ---------------------------------------------------------------------
-- Journal d'audit — partitionné par mois, en ajout seul (inviolable)
-- Alimenté par : (1) le backend pour les LECTURES de DME avec finalité,
--                (2) les triggers en base pour toute MODIFICATION sensible.
-- ---------------------------------------------------------------------
CREATE TYPE audit_action AS ENUM ('create', 'read', 'update', 'delete', 'export', 'print', 'login', 'logout', 'login_failed', 'permission_denied');

CREATE TABLE audit_logs (
  id           BIGINT GENERATED ALWAYS AS IDENTITY,
  occurred_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  user_id      UUID,                     -- pas de FK : le journal doit survivre aux comptes
  action       audit_action NOT NULL,
  entity       VARCHAR(60)  NOT NULL,    -- nom de table / ressource
  entity_id    TEXT,
  patient_id   UUID,                     -- pour retrouver « qui a consulté le dossier de X »
  purpose      TEXT,                     -- finalité de l'accès (exigence CDC 10.4)
  ip           INET,
  user_agent   TEXT,
  request_id   VARCHAR(64),
  old_values   JSONB,
  new_values   JSONB,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX idx_audit_entity  ON audit_logs (entity, entity_id);
CREATE INDEX idx_audit_user    ON audit_logs (user_id, occurred_at);
CREATE INDEX idx_audit_patient ON audit_logs (patient_id, occurred_at) WHERE patient_id IS NOT NULL;

-- Partition par défaut + création des partitions mensuelles
CREATE TABLE audit_logs_default PARTITION OF audit_logs DEFAULT;

CREATE OR REPLACE FUNCTION create_audit_partition(p_month DATE) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_start DATE := date_trunc('month', p_month);
  v_end   DATE := v_start + INTERVAL '1 month';
  v_name  TEXT := 'audit_logs_' || to_char(v_start, 'YYYY_MM');
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF audit_logs FOR VALUES FROM (%L) TO (%L)',
    v_name, v_start, v_end);
END $$;
COMMENT ON FUNCTION create_audit_partition IS
  'À appeler chaque mois par le planificateur (BullMQ) pour le mois suivant.';

-- Interdiction de modifier ou supprimer une ligne d'un journal (audit, mouvements de stock)
CREATE OR REPLACE FUNCTION fn_audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La table % est en ajout seul (% interdit)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER trg_audit_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION fn_audit_immutable();
CREATE TRIGGER trg_audit_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION fn_audit_immutable();

-- Trigger générique : trace toute modification d'une table sensible
CREATE OR REPLACE FUNCTION fn_audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_row     JSONB;
  v_patient UUID;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_patient := CASE
                 WHEN TG_TABLE_NAME = 'patients' THEN (v_row->>'id')::uuid
                 ELSE NULLIF(v_row->>'patient_id', '')::uuid
               END;

  INSERT INTO audit_logs (user_id, action, entity, entity_id, patient_id, ip, request_id, old_values, new_values)
  VALUES (
    fn_app_user_id(),
    CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'UPDATE' THEN 'update' ELSE 'delete' END::audit_action,
    TG_TABLE_NAME,
    v_row->>'id',
    v_patient,
    NULLIF(current_setting('app.ip', true), '')::inet,
    NULLIF(current_setting('app.request_id', true), ''),
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) - 'password_hash' - 'mfa_secret_enc' END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) - 'password_hash' - 'mfa_secret_enc' END
  );
  RETURN NULL;
END $$;

-- Triggers updated_at
CREATE TRIGGER trg_facilities_upd  BEFORE UPDATE ON facilities  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_departments_upd BEFORE UPDATE ON departments FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_users_upd       BEFORE UPDATE ON users       FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_roles_upd       BEFORE UPDATE ON roles       FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_staff_upd       BEFORE UPDATE ON staff       FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Audit des changements de comptes et de droits
CREATE TRIGGER trg_users_audit       AFTER INSERT OR UPDATE OR DELETE ON users            FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_user_roles_audit  AFTER INSERT OR UPDATE OR DELETE ON user_roles       FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_role_perms_audit  AFTER INSERT OR UPDATE OR DELETE ON role_permissions FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 02 : Patients, assurances, consentements et Dossier Médical (DME)
-- Module NestJS : patients
-- =====================================================================

-- ---------------------------------------------------------------------
-- Référentiel CIM-10 (chargé depuis la liste officielle OMS)
-- ---------------------------------------------------------------------
CREATE TABLE icd10_codes (
  code        VARCHAR(10)  PRIMARY KEY,       -- ex. I10, E11.9
  label       VARCHAR(255) NOT NULL,
  label_mg    VARCHAR(255),                   -- libellé malgache (optionnel)
  chapter     VARCHAR(10),
  category    VARCHAR(10),                    -- ex. I10 pour I10.0
  is_active   BOOLEAN      NOT NULL DEFAULT true
);
CREATE INDEX idx_icd10_label_trgm ON icd10_codes USING gin (label gin_trgm_ops);

-- ---------------------------------------------------------------------
-- Organismes payeurs (assurances, mutuelles, employeurs) — tiers payant
-- ---------------------------------------------------------------------
CREATE TYPE insurer_type AS ENUM ('insurance', 'mutual', 'employer', 'ngo', 'state', 'other');

CREATE TABLE insurers (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  VARCHAR(20)  NOT NULL UNIQUE,
  name                  VARCHAR(150) NOT NULL,
  insurer_type          insurer_type NOT NULL,
  default_coverage_pct  NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (default_coverage_pct BETWEEN 0 AND 100),
  phone                 VARCHAR(30),
  email                 CITEXT,
  address               TEXT,
  is_active             BOOLEAN      NOT NULL DEFAULT true,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Patients
-- ---------------------------------------------------------------------
CREATE TYPE sex_code       AS ENUM ('M', 'F', 'O');
CREATE TYPE marital_status AS ENUM ('single', 'married', 'divorced', 'widowed', 'cohabiting', 'unknown');

CREATE TABLE patients (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_no          VARCHAR(20)  NOT NULL UNIQUE,          -- ex. PAT-2026-000123
  last_name           VARCHAR(100) NOT NULL,
  first_name          VARCHAR(100) NOT NULL,
  birth_name          VARCHAR(100),                          -- nom de naissance
  dob                 DATE         NOT NULL,
  dob_is_estimated    BOOLEAN      NOT NULL DEFAULT false,   -- date approximative (fréquent)
  sex                 sex_code     NOT NULL,
  national_id         VARCHAR(30),                           -- CIN
  phone               VARCHAR(30),
  phone_alt           VARCHAR(30),
  email               CITEXT,
  address             TEXT,
  fokontany           VARCHAR(100),
  city                VARCHAR(100),
  region              VARCHAR(100),
  occupation          VARCHAR(100),
  marital_status      marital_status NOT NULL DEFAULT 'unknown',
  preferred_language  VARCHAR(5)   NOT NULL DEFAULT 'fr' CHECK (preferred_language IN ('fr', 'mg')),
  photo_document_id   UUID,
  is_deceased         BOOLEAN      NOT NULL DEFAULT false,
  deceased_at         TIMESTAMPTZ,
  merged_into_id      UUID REFERENCES patients(id),          -- fusion de doublons
  merged_at           TIMESTAMPTZ,
  registered_facility_id UUID REFERENCES facilities(id),
  portal_user_id      UUID UNIQUE REFERENCES users(id),      -- compte du portail patient
  created_by          UUID REFERENCES users(id),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  deleted_at          TIMESTAMPTZ,
  CONSTRAINT chk_patient_dob     CHECK (dob <= CURRENT_DATE AND dob > DATE '1900-01-01'),
  CONSTRAINT chk_patient_death   CHECK (NOT is_deceased OR deceased_at IS NOT NULL),
  CONSTRAINT chk_patient_merge   CHECK (merged_into_id IS NULL OR merged_into_id <> id),
  CONSTRAINT chk_patient_contact CHECK (phone IS NOT NULL OR phone_alt IS NOT NULL OR email IS NOT NULL OR address IS NOT NULL)
);
-- Recherche et détection de doublons
CREATE INDEX idx_patients_name      ON patients (last_name, first_name) WHERE deleted_at IS NULL;
CREATE INDEX idx_patients_name_trgm ON patients USING gin ((last_name || ' ' || first_name) gin_trgm_ops);
CREATE INDEX idx_patients_phone     ON patients (phone) WHERE phone IS NOT NULL;
CREATE INDEX idx_patients_dob       ON patients (dob);
CREATE UNIQUE INDEX uq_patients_national_id ON patients (national_id)
  WHERE national_id IS NOT NULL AND deleted_at IS NULL AND merged_into_id IS NULL;

-- Couverture d'assurance du patient
CREATE TABLE patient_insurances (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id    UUID         NOT NULL REFERENCES patients(id),
  insurer_id    UUID         NOT NULL REFERENCES insurers(id),
  policy_no     VARCHAR(50),
  coverage_pct  NUMERIC(5,2) NOT NULL CHECK (coverage_pct BETWEEN 0 AND 100),
  ceiling_amount NUMERIC(14,2),                       -- plafond éventuel
  valid_from    DATE         NOT NULL,
  valid_to      DATE,
  is_primary    BOOLEAN      NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT chk_pi_dates CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX idx_patient_ins ON patient_insurances (patient_id);

-- Personnes à contacter / tuteurs légaux
CREATE TABLE patient_contacts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id         UUID         NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  full_name          VARCHAR(150) NOT NULL,
  relationship       VARCHAR(50)  NOT NULL,
  phone              VARCHAR(30)  NOT NULL,
  is_legal_guardian  BOOLEAN      NOT NULL DEFAULT false,
  is_emergency       BOOLEAN      NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX idx_patient_contacts ON patient_contacts (patient_id);

-- Consentements (RGPD) — un enregistrement par recueil ou retrait
CREATE TYPE consent_type AS ENUM ('data_processing', 'sms_contact', 'email_contact', 'whatsapp_contact', 'data_sharing', 'portal_access', 'care_procedure');

CREATE TABLE patient_consents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id    UUID         NOT NULL REFERENCES patients(id),
  consent_type  consent_type NOT NULL,
  granted       BOOLEAN      NOT NULL,
  method        VARCHAR(30)  NOT NULL DEFAULT 'paper',   -- paper | digital | verbal
  document_id   UUID,                                    -- formulaire signé scanné
  collected_by  UUID REFERENCES users(id),
  collected_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  revoked_at    TIMESTAMPTZ
);
CREATE INDEX idx_consents_patient ON patient_consents (patient_id, consent_type, collected_at DESC);

-- ---------------------------------------------------------------------
-- Dossier Médical Électronique (1 patient = 1 DME)
-- ---------------------------------------------------------------------
CREATE TYPE blood_group AS ENUM ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'unknown');

CREATE TABLE medical_records (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   UUID        NOT NULL UNIQUE REFERENCES patients(id),
  blood_group  blood_group NOT NULL DEFAULT 'unknown',
  summary      TEXT,                                   -- synthèse médicale
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Allergies (la détection d'interactions se fait sur la DCI)
CREATE TYPE allergen_type     AS ENUM ('drug', 'food', 'environment', 'other');
CREATE TYPE severity_level    AS ENUM ('mild', 'moderate', 'severe', 'life_threatening');

CREATE TABLE allergies (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id     UUID           NOT NULL REFERENCES patients(id),
  allergen_type  allergen_type  NOT NULL,
  substance      VARCHAR(150)   NOT NULL,     -- pour un médicament : la DCI (ex. amoxicilline)
  reaction       TEXT,
  severity       severity_level NOT NULL DEFAULT 'moderate',
  is_active      BOOLEAN        NOT NULL DEFAULT true,
  recorded_by    UUID REFERENCES users(id),
  recorded_at    TIMESTAMPTZ    NOT NULL DEFAULT now()
);
CREATE INDEX idx_allergies_patient ON allergies (patient_id) WHERE is_active;
CREATE INDEX idx_allergies_substance ON allergies (lower(substance)) WHERE allergen_type = 'drug' AND is_active;

-- Antécédents (médicaux, chirurgicaux, familiaux…) et maladies chroniques
CREATE TYPE history_type AS ENUM ('medical', 'surgical', 'family', 'obstetric', 'lifestyle', 'vaccination');

CREATE TABLE medical_history (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   UUID         NOT NULL REFERENCES patients(id),
  history_type history_type NOT NULL,
  icd10_code   VARCHAR(10) REFERENCES icd10_codes(code),
  label        VARCHAR(255) NOT NULL,
  onset_date   DATE,
  is_chronic   BOOLEAN      NOT NULL DEFAULT false,   -- suivi maladies chroniques
  is_active    BOOLEAN      NOT NULL DEFAULT true,
  notes        TEXT,
  recorded_by  UUID REFERENCES users(id),
  recorded_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX idx_history_patient ON medical_history (patient_id);
CREATE INDEX idx_history_chronic ON medical_history (icd10_code) WHERE is_chronic AND is_active;

-- Paramètres vitaux (forte volumétrie). L'IMC est calculé par l'application
-- et stocké ; sa cohérence avec poids/taille est vérifiée par contrainte.
CREATE TABLE vitals (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id       UUID         NOT NULL REFERENCES patients(id),
  consultation_id  UUID,                         -- FK ajoutée en 04
  stay_id          UUID,                         -- FK ajoutée en 09
  measured_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  measured_by      UUID REFERENCES staff(id),
  systolic_bp      SMALLINT     CHECK (systolic_bp  BETWEEN 40 AND 300),   -- mmHg
  diastolic_bp     SMALLINT     CHECK (diastolic_bp BETWEEN 20 AND 200),
  heart_rate       SMALLINT     CHECK (heart_rate   BETWEEN 20 AND 300),   -- bpm
  resp_rate        SMALLINT     CHECK (resp_rate    BETWEEN 4  AND 80),    -- /min
  temperature_c    NUMERIC(4,1) CHECK (temperature_c BETWEEN 30 AND 45),
  spo2             SMALLINT     CHECK (spo2 BETWEEN 50 AND 100),           -- %
  weight_kg        NUMERIC(5,2) CHECK (weight_kg BETWEEN 0.3 AND 400),
  height_cm        NUMERIC(5,1) CHECK (height_cm BETWEEN 20 AND 250),
  bmi              NUMERIC(5,2),
  glycemia_g_l     NUMERIC(4,2) CHECK (glycemia_g_l BETWEEN 0.1 AND 10),   -- g/L
  pain_score       SMALLINT     CHECK (pain_score BETWEEN 0 AND 10),
  notes            TEXT,
  CONSTRAINT chk_vitals_bp  CHECK (systolic_bp IS NULL OR diastolic_bp IS NULL OR systolic_bp > diastolic_bp),
  CONSTRAINT chk_vitals_bmi CHECK (
    bmi IS NULL OR (
      weight_kg IS NOT NULL AND height_cm IS NOT NULL
      AND abs(bmi - weight_kg / ((height_cm / 100.0) ^ 2)) < 0.1
    ))
);
CREATE INDEX idx_vitals_patient ON vitals (patient_id, measured_at DESC);

-- Triggers
CREATE TRIGGER trg_insurers_upd  BEFORE UPDATE ON insurers        FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_patients_upd  BEFORE UPDATE ON patients        FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_records_upd   BEFORE UPDATE ON medical_records FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TRIGGER trg_patients_audit  AFTER INSERT OR UPDATE OR DELETE ON patients         FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_records_audit   AFTER INSERT OR UPDATE OR DELETE ON medical_records  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_allergies_audit AFTER INSERT OR UPDATE OR DELETE ON allergies        FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_history_audit   AFTER INSERT OR UPDATE OR DELETE ON medical_history  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_consents_audit  AFTER INSERT OR UPDATE OR DELETE ON patient_consents FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Création automatique du DME à la création d'un patient
CREATE OR REPLACE FUNCTION fn_create_medical_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO medical_records (patient_id) VALUES (NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER trg_patients_create_record AFTER INSERT ON patients
  FOR EACH ROW EXECUTE FUNCTION fn_create_medical_record();
-- =====================================================================
-- 03 : Rendez-vous, agendas, liste d'attente et file d'attente
-- Modules NestJS : appointments / queue
-- =====================================================================

-- ---------------------------------------------------------------------
-- Agendas : disponibilités hebdomadaires récurrentes des praticiens
-- ---------------------------------------------------------------------
CREATE TABLE staff_schedules (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id      UUID        NOT NULL REFERENCES staff(id),
  facility_id   UUID        NOT NULL REFERENCES facilities(id),
  weekday       SMALLINT    NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- 1 = lundi (ISO)
  start_time    TIME        NOT NULL,
  end_time      TIME        NOT NULL,
  slot_minutes  SMALLINT    NOT NULL DEFAULT 20 CHECK (slot_minutes BETWEEN 5 AND 240),
  max_overbook  SMALLINT    NOT NULL DEFAULT 0 CHECK (max_overbook >= 0),  -- surbooking maîtrisé
  valid_from    DATE        NOT NULL DEFAULT CURRENT_DATE,
  valid_to      DATE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_schedule_time  CHECK (end_time > start_time),
  CONSTRAINT chk_schedule_dates CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX idx_schedules_staff ON staff_schedules (staff_id, weekday);

-- Absences, congés, formations (bloquent les créneaux)
CREATE TABLE staff_absences (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id    UUID        NOT NULL REFERENCES staff(id),
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,
  reason      VARCHAR(150),
  created_by  UUID REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_absence CHECK (ends_at > starts_at)
);
CREATE INDEX idx_absences_staff ON staff_absences USING gist (staff_id, tstzrange(starts_at, ends_at));

-- ---------------------------------------------------------------------
-- Rendez-vous
-- ---------------------------------------------------------------------
CREATE TYPE appointment_status AS ENUM (
  'pending_validation',  -- à valider (canaux indirects)
  'planned',             -- planifié
  'confirmed',           -- confirmé par le patient
  'checked_in',          -- patient arrivé
  'completed',           -- honoré
  'cancelled',           -- annulé
  'rescheduled',         -- reporté (remplacé par un autre RDV)
  'no_show'              -- non honoré
);
CREATE TYPE booking_channel AS ENUM ('web', 'mobile', 'phone', 'sms', 'email', 'walk_in', 'whatsapp');

CREATE TABLE appointments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id          UUID               NOT NULL REFERENCES facilities(id),
  patient_id           UUID               NOT NULL REFERENCES patients(id),
  staff_id             UUID               NOT NULL REFERENCES staff(id),
  specialty_id         UUID REFERENCES specialties(id),
  slot_start           TIMESTAMPTZ        NOT NULL,
  slot_end             TIMESTAMPTZ        NOT NULL,
  status               appointment_status NOT NULL DEFAULT 'planned',
  channel              booking_channel    NOT NULL,
  reason               VARCHAR(255),
  is_urgent            BOOLEAN            NOT NULL DEFAULT false,
  is_overbooked        BOOLEAN            NOT NULL DEFAULT false,
  recurrence_group_id  UUID,               -- série de RDV (maladies chroniques)
  rescheduled_from_id  UUID REFERENCES appointments(id),
  validated_by         UUID REFERENCES users(id),
  validated_at         TIMESTAMPTZ,
  cancelled_at         TIMESTAMPTZ,
  cancel_reason        VARCHAR(255),
  created_by           UUID REFERENCES users(id),     -- NULL si pris par le patient lui-même
  created_at           TIMESTAMPTZ        NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ        NOT NULL DEFAULT now(),
  CONSTRAINT chk_appt_slot   CHECK (slot_end > slot_start),
  CONSTRAINT chk_appt_cancel CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
  -- Un praticien ne peut pas avoir deux RDV qui se CHEVAUCHENT
  -- (sauf surbooking explicite ou RDV annulés / reportés / non honorés).
  -- Corrige la contrainte UNIQUE(staff_id, slot_start) du CDC qui ne
  -- détectait que les RDV commençant exactement à la même heure.
  CONSTRAINT excl_appt_overlap EXCLUDE USING gist (
    staff_id WITH =,
    tstzrange(slot_start, slot_end) WITH &&
  ) WHERE (status NOT IN ('cancelled', 'rescheduled', 'no_show') AND NOT is_overbooked)
);
CREATE INDEX idx_appt_staff_day   ON appointments (staff_id, slot_start);
CREATE INDEX idx_appt_patient     ON appointments (patient_id, slot_start DESC);
CREATE INDEX idx_appt_to_validate ON appointments (facility_id, created_at) WHERE status = 'pending_validation';

-- Liste d'attente (aucun créneau disponible)
CREATE TYPE waitlist_status AS ENUM ('waiting', 'offered', 'booked', 'expired', 'cancelled');

CREATE TABLE appointment_waitlist (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     UUID            NOT NULL REFERENCES facilities(id),
  patient_id      UUID            NOT NULL REFERENCES patients(id),
  staff_id        UUID REFERENCES staff(id),
  specialty_id    UUID REFERENCES specialties(id),
  preferred_from  DATE,
  preferred_to    DATE,
  reason          VARCHAR(255),
  status          waitlist_status NOT NULL DEFAULT 'waiting',
  appointment_id  UUID REFERENCES appointments(id),
  created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),
  CONSTRAINT chk_waitlist_target CHECK (staff_id IS NOT NULL OR specialty_id IS NOT NULL)
);
CREATE INDEX idx_waitlist_open ON appointment_waitlist (facility_id, created_at) WHERE status = 'waiting';

-- ---------------------------------------------------------------------
-- Orientation et file d'attente (tickets du jour)
-- ---------------------------------------------------------------------
CREATE TYPE queue_priority AS ENUM ('normal', 'priority', 'urgent', 'emergency');
CREATE TYPE queue_status   AS ENUM ('waiting', 'called', 'in_consultation', 'done', 'absent', 'transferred', 'cancelled');

CREATE TABLE queue_tickets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id     UUID           NOT NULL REFERENCES facilities(id),
  queue_date      DATE           NOT NULL DEFAULT CURRENT_DATE,
  ticket_no       VARCHAR(10)    NOT NULL,             -- affiché en salle : A-012
  patient_id      UUID           NOT NULL REFERENCES patients(id),
  appointment_id  UUID REFERENCES appointments(id),
  staff_id        UUID REFERENCES staff(id),           -- médecin affecté
  department_id   UUID REFERENCES departments(id),
  priority        queue_priority NOT NULL DEFAULT 'normal',
  triage_level    SMALLINT       CHECK (triage_level BETWEEN 1 AND 5),  -- 1 = le plus grave
  reason          VARCHAR(255),
  status          queue_status   NOT NULL DEFAULT 'waiting',
  arrived_at      TIMESTAMPTZ    NOT NULL DEFAULT now(),
  called_at       TIMESTAMPTZ,
  call_count      SMALLINT       NOT NULL DEFAULT 0,
  started_at      TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  transferred_from_id UUID REFERENCES queue_tickets(id),
  created_by      UUID REFERENCES users(id),
  UNIQUE (facility_id, queue_date, ticket_no),
  CONSTRAINT chk_queue_target CHECK (staff_id IS NOT NULL OR department_id IS NOT NULL)
);
-- Ordre d'appel : priorité puis heure d'arrivée
CREATE INDEX idx_queue_live ON queue_tickets (facility_id, queue_date, staff_id, priority DESC, arrived_at)
  WHERE status IN ('waiting', 'called');
-- Un patient n'a qu'un ticket actif par jour et par site
CREATE UNIQUE INDEX uq_queue_patient_active ON queue_tickets (facility_id, queue_date, patient_id)
  WHERE status IN ('waiting', 'called', 'in_consultation');

CREATE TRIGGER trg_appointments_upd BEFORE UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
-- =====================================================================
-- 04 : Catalogues et tarifs (actes, médicaments, analyses, imagerie)
-- Paramétrés par l'administration / le responsable financier.
-- Les prix sont en ariary (MGA) et RECOPIÉS sur chaque ligne de facture,
-- pour qu'un changement de tarif ne modifie pas les factures passées.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Actes médicaux et prestations facturables
-- ---------------------------------------------------------------------
CREATE TYPE act_category AS ENUM ('consultation', 'procedure', 'nursing', 'room_day', 'certificate', 'administrative', 'other');

CREATE TABLE medical_acts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code          VARCHAR(20)   NOT NULL UNIQUE,
  name          VARCHAR(200)  NOT NULL,
  category      act_category  NOT NULL,
  specialty_id  UUID REFERENCES specialties(id),
  price         NUMERIC(14,2) NOT NULL CHECK (price >= 0),
  is_active     BOOLEAN       NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Catalogue des médicaments
-- ---------------------------------------------------------------------
CREATE TYPE drug_route AS ENUM ('oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'vaginal', 'ophthalmic', 'otic', 'nasal', 'sublingual', 'other');

CREATE TABLE drugs (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                   VARCHAR(30)   NOT NULL UNIQUE,
  name                   VARCHAR(200)  NOT NULL,        -- nom commercial
  dci                    VARCHAR(200)  NOT NULL,        -- DCI / générique (substitution, interactions, allergies)
  form                   VARCHAR(50)   NOT NULL,        -- comprimé, sirop, injectable…
  strength               VARCHAR(50),                   -- 500 mg, 250 mg/5 mL
  dispensing_unit        VARCHAR(30)   NOT NULL,        -- unité de stock : comprimé, flacon, ampoule
  default_route          drug_route,
  therapeutic_class      VARCHAR(100),
  atc_code               VARCHAR(10),
  unit_price             NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  reorder_level          INTEGER       NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),  -- seuil de réappro
  is_critical            BOOLEAN       NOT NULL DEFAULT false,   -- « zéro rupture » (CDC 1.2)
  is_controlled          BOOLEAN       NOT NULL DEFAULT false,   -- stupéfiants / psychotropes
  requires_prescription  BOOLEAN       NOT NULL DEFAULT true,
  is_active              BOOLEAN       NOT NULL DEFAULT true,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_drugs_dci       ON drugs (lower(dci));
CREATE INDEX idx_drugs_name_trgm ON drugs USING gin (name gin_trgm_ops);

-- Interactions entre substances (DCI), utilisées à la prescription et à la dispensation
CREATE TYPE interaction_severity AS ENUM ('minor', 'moderate', 'major', 'contraindicated');

CREATE TABLE drug_interactions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dci_a      VARCHAR(200)         NOT NULL,
  dci_b      VARCHAR(200)         NOT NULL,
  severity   interaction_severity NOT NULL,
  description TEXT                NOT NULL,
  recommendation TEXT,
  CONSTRAINT chk_interaction_order CHECK (lower(dci_a) < lower(dci_b)),   -- paire stockée une seule fois
  UNIQUE (dci_a, dci_b)
);

-- ---------------------------------------------------------------------
-- Catalogue des analyses de laboratoire (un examen peut être un bilan
-- composé de sous-analyses : NFS -> hémoglobine, leucocytes…)
-- ---------------------------------------------------------------------
CREATE TYPE specimen_type AS ENUM ('blood', 'serum', 'plasma', 'urine', 'stool', 'csf', 'swab', 'sputum', 'tissue', 'other');
CREATE TYPE result_kind   AS ENUM ('numeric', 'text', 'choice');

CREATE TABLE lab_tests (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code             VARCHAR(30)   NOT NULL UNIQUE,
  name             VARCHAR(200)  NOT NULL,
  parent_test_id   UUID REFERENCES lab_tests(id),     -- composant d'un bilan
  category         VARCHAR(100),                       -- hématologie, biochimie…
  specimen_type    specimen_type NOT NULL,
  result_kind      result_kind   NOT NULL DEFAULT 'numeric',
  unit             VARCHAR(30),
  allowed_values   TEXT[],                              -- pour result_kind = 'choice' (positif/négatif)
  price            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),  -- 0 pour un composant
  turnaround_hours SMALLINT,                            -- délai de rendu cible
  display_order    SMALLINT      NOT NULL DEFAULT 0,
  is_active        BOOLEAN       NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_lab_test_parent CHECK (parent_test_id IS NULL OR parent_test_id <> id)
);
CREATE INDEX idx_lab_tests_parent ON lab_tests (parent_test_id);

-- Valeurs de référence selon le sexe et l'âge (alertes hors normes)
CREATE TABLE lab_reference_ranges (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id        UUID         NOT NULL REFERENCES lab_tests(id) ON DELETE CASCADE,
  sex            sex_code,                    -- NULL = les deux
  age_min_days   INTEGER      NOT NULL DEFAULT 0,
  age_max_days   INTEGER      NOT NULL DEFAULT 54750,   -- 150 ans
  low            NUMERIC(12,4),
  high           NUMERIC(12,4),
  critical_low   NUMERIC(12,4),
  critical_high  NUMERIC(12,4),
  reference_text VARCHAR(100),               -- ex. « Négatif »
  CONSTRAINT chk_range_age  CHECK (age_max_days > age_min_days),
  CONSTRAINT chk_range_vals CHECK (low IS NULL OR high IS NULL OR high >= low)
);
CREATE INDEX idx_lab_ranges_test ON lab_reference_ranges (test_id);

-- ---------------------------------------------------------------------
-- Catalogue des examens d'imagerie
-- ---------------------------------------------------------------------
CREATE TYPE imaging_modality AS ENUM ('xray', 'ultrasound', 'ct', 'mri', 'mammography', 'ecg', 'endoscopy', 'other');

CREATE TABLE imaging_exams (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(30)      NOT NULL UNIQUE,
  name        VARCHAR(200)     NOT NULL,
  modality    imaging_modality NOT NULL,
  body_part   VARCHAR(100),
  price       NUMERIC(14,2)    NOT NULL CHECK (price >= 0),
  duration_minutes SMALLINT,
  preparation TEXT,                               -- consignes au patient (à jeun…)
  is_active   BOOLEAN          NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ      NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ      NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_acts_upd      BEFORE UPDATE ON medical_acts  FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_drugs_upd     BEFORE UPDATE ON drugs         FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_labtests_upd  BEFORE UPDATE ON lab_tests     FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_imgexams_upd  BEFORE UPDATE ON imaging_exams FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

-- Les changements de tarifs sont audités
CREATE TRIGGER trg_acts_audit  AFTER UPDATE OF price ON medical_acts FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_drugs_audit AFTER UPDATE OF unit_price ON drugs  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 05 : Consultation médicale, diagnostics CIM-10, ordonnances,
--      certificats et demandes d'examens (labo / imagerie)
-- Module NestJS : consultations (+ laboratory, imaging pour les demandes)
-- =====================================================================

CREATE TYPE consultation_type   AS ENUM ('first_visit', 'follow_up', 'emergency', 'chronic_follow_up', 'teleconsultation', 'inpatient_round');
CREATE TYPE consultation_status AS ENUM ('open', 'closed', 'cancelled');

CREATE TABLE consultations (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id        UUID                NOT NULL REFERENCES facilities(id),
  patient_id         UUID                NOT NULL REFERENCES patients(id),
  staff_id           UUID                NOT NULL REFERENCES staff(id),    -- médecin
  appointment_id     UUID REFERENCES appointments(id),
  queue_ticket_id    UUID REFERENCES queue_tickets(id),
  stay_id            UUID,                                                 -- visite en hospitalisation (FK en 08)
  consultation_type  consultation_type   NOT NULL DEFAULT 'first_visit',
  template_code      VARCHAR(50),                    -- modèle par spécialité
  reason             TEXT                NOT NULL,   -- motif
  history_of_illness TEXT,                           -- anamnèse
  clinical_exam      TEXT,                           -- examen clinique
  structured_exam    JSONB,                          -- champs propres au modèle de spécialité
  observations       TEXT,
  conclusion         TEXT,
  follow_up_date     DATE,                           -- RDV de suivi conseillé
  status             consultation_status NOT NULL DEFAULT 'open',
  started_at         TIMESTAMPTZ         NOT NULL DEFAULT now(),
  closed_at          TIMESTAMPTZ,
  created_at         TIMESTAMPTZ         NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ         NOT NULL DEFAULT now(),
  CONSTRAINT chk_consult_closed CHECK (status <> 'closed' OR closed_at IS NOT NULL),
  CONSTRAINT chk_consult_dates  CHECK (closed_at IS NULL OR closed_at >= started_at)
);
CREATE INDEX idx_consult_patient ON consultations (patient_id, started_at DESC);
CREATE INDEX idx_consult_staff   ON consultations (staff_id, started_at DESC);
CREATE INDEX idx_consult_open    ON consultations (staff_id) WHERE status = 'open';

-- Une consultation clôturée n'est plus modifiable (sauf annulation tracée)
CREATE OR REPLACE FUNCTION fn_consultation_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'closed' AND NEW.status = 'closed' AND
     (NEW.reason, NEW.clinical_exam, NEW.observations, NEW.conclusion)
       IS DISTINCT FROM (OLD.reason, OLD.clinical_exam, OLD.observations, OLD.conclusion) THEN
    RAISE EXCEPTION 'Consultation % clôturée : ajoutez un complément au lieu de la modifier', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_consult_lock BEFORE UPDATE ON consultations FOR EACH ROW EXECUTE FUNCTION fn_consultation_lock();

-- Compléments ajoutés après clôture (traçabilité)
CREATE TABLE consultation_addenda (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id  UUID        NOT NULL REFERENCES consultations(id),
  author_id        UUID        NOT NULL REFERENCES staff(id),
  content          TEXT        NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE vitals ADD CONSTRAINT fk_vitals_consultation
  FOREIGN KEY (consultation_id) REFERENCES consultations(id);

-- ---------------------------------------------------------------------
-- Diagnostics CIM-10
-- ---------------------------------------------------------------------
CREATE TYPE diagnosis_certainty AS ENUM ('suspected', 'probable', 'confirmed', 'ruled_out');

CREATE TABLE consultation_diagnoses (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id  UUID                NOT NULL REFERENCES consultations(id) ON DELETE CASCADE,
  patient_id       UUID                NOT NULL REFERENCES patients(id),    -- dénormalisé pour les stats
  icd10_code       VARCHAR(10)         NOT NULL REFERENCES icd10_codes(code),
  label            VARCHAR(255),                    -- précision libre
  is_primary       BOOLEAN             NOT NULL DEFAULT false,
  certainty        diagnosis_certainty NOT NULL DEFAULT 'confirmed',
  created_at       TIMESTAMPTZ         NOT NULL DEFAULT now(),
  UNIQUE (consultation_id, icd10_code)
);
CREATE UNIQUE INDEX uq_diag_primary ON consultation_diagnoses (consultation_id) WHERE is_primary;
CREATE INDEX idx_diag_icd10 ON consultation_diagnoses (icd10_code, created_at);   -- top pathologies

-- ---------------------------------------------------------------------
-- Ordonnances (médicaments)
-- ---------------------------------------------------------------------
CREATE TYPE prescription_status AS ENUM ('draft', 'active', 'partially_dispensed', 'dispensed', 'cancelled', 'expired');

CREATE TABLE prescriptions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_no  VARCHAR(20)         NOT NULL UNIQUE,          -- ORD-2026-000123
  patient_id       UUID                NOT NULL REFERENCES patients(id),
  prescriber_id    UUID                NOT NULL REFERENCES staff(id),
  consultation_id  UUID REFERENCES consultations(id),
  stay_id          UUID,                                         -- prescription hospitalière (FK en 08)
  status           prescription_status NOT NULL DEFAULT 'active',
  issued_at        TIMESTAMPTZ         NOT NULL DEFAULT now(),
  valid_until      DATE,
  notes            TEXT,
  document_id      UUID,                                         -- PDF généré
  cancelled_reason VARCHAR(255),
  created_at       TIMESTAMPTZ         NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ         NOT NULL DEFAULT now(),
  CONSTRAINT chk_presc_origin CHECK (consultation_id IS NOT NULL OR stay_id IS NOT NULL)
);
CREATE INDEX idx_presc_patient ON prescriptions (patient_id, issued_at DESC);
CREATE INDEX idx_presc_to_serve ON prescriptions (issued_at) WHERE status IN ('active', 'partially_dispensed');

CREATE TABLE prescription_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id    UUID          NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  drug_id            UUID          NOT NULL REFERENCES drugs(id),
  dose               VARCHAR(50)   NOT NULL,          -- 1 comprimé, 500 mg
  route              drug_route    NOT NULL,
  frequency          VARCHAR(50)   NOT NULL,          -- 3 fois/jour, toutes les 8 h
  times_per_day      SMALLINT      CHECK (times_per_day BETWEEN 1 AND 24),  -- pour le plan d'administration
  duration_days      SMALLINT      CHECK (duration_days > 0),
  quantity           NUMERIC(10,2) NOT NULL CHECK (quantity > 0),   -- en unités de dispensation
  quantity_dispensed NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (quantity_dispensed >= 0),
  instructions       TEXT,                            -- avant les repas…
  is_substitutable   BOOLEAN       NOT NULL DEFAULT true,
  is_prn             BOOLEAN       NOT NULL DEFAULT false,          -- si besoin
  interaction_override_reason TEXT,                   -- justification si alerte ignorée
  position           SMALLINT      NOT NULL DEFAULT 1,
  CONSTRAINT chk_presc_qty CHECK (quantity_dispensed <= quantity)
);
CREATE INDEX idx_presc_lines ON prescription_lines (prescription_id);
CREATE INDEX idx_presc_lines_drug ON prescription_lines (drug_id);   -- médicaments les plus prescrits

-- ---------------------------------------------------------------------
-- Certificats médicaux générés
-- ---------------------------------------------------------------------
CREATE TYPE certificate_type AS ENUM ('medical', 'sick_leave', 'fitness', 'school', 'sport', 'death', 'other');

CREATE TABLE medical_certificates (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  certificate_no   VARCHAR(20)      NOT NULL UNIQUE,
  patient_id       UUID             NOT NULL REFERENCES patients(id),
  consultation_id  UUID REFERENCES consultations(id),
  issued_by        UUID             NOT NULL REFERENCES staff(id),
  certificate_type certificate_type NOT NULL,
  content          TEXT             NOT NULL,
  rest_days        SMALLINT         CHECK (rest_days >= 0),
  valid_from       DATE,
  valid_to         DATE,
  document_id      UUID,
  issued_at        TIMESTAMPTZ      NOT NULL DEFAULT now()
);
CREATE INDEX idx_certificates_patient ON medical_certificates (patient_id);

-- ---------------------------------------------------------------------
-- Demandes d'analyses de laboratoire
-- ---------------------------------------------------------------------
CREATE TYPE order_priority     AS ENUM ('routine', 'urgent', 'stat');
CREATE TYPE lab_request_status AS ENUM ('requested', 'sample_collected', 'in_progress', 'partially_validated', 'validated', 'cancelled');

CREATE TABLE lab_requests (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no       VARCHAR(20)        NOT NULL UNIQUE,      -- LAB-2026-000123
  facility_id      UUID               NOT NULL REFERENCES facilities(id),
  patient_id       UUID               NOT NULL REFERENCES patients(id),
  requested_by     UUID               NOT NULL REFERENCES staff(id),
  consultation_id  UUID REFERENCES consultations(id),
  stay_id          UUID,
  priority         order_priority     NOT NULL DEFAULT 'routine',
  clinical_info    TEXT,                                    -- renseignements cliniques
  status           lab_request_status NOT NULL DEFAULT 'requested',
  requested_at     TIMESTAMPTZ        NOT NULL DEFAULT now(),
  completed_at     TIMESTAMPTZ,                             -- toutes analyses validées (délai de rendu)
  cancelled_reason VARCHAR(255)
);
CREATE INDEX idx_lab_req_patient ON lab_requests (patient_id, requested_at DESC);
CREATE INDEX idx_lab_req_pending ON lab_requests (facility_id, priority DESC, requested_at)
  WHERE status NOT IN ('validated', 'cancelled');

CREATE TABLE lab_request_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  UUID          NOT NULL REFERENCES lab_requests(id) ON DELETE CASCADE,
  test_id     UUID          NOT NULL REFERENCES lab_tests(id),
  status      lab_request_status NOT NULL DEFAULT 'requested',
  price       NUMERIC(14,2) NOT NULL CHECK (price >= 0),          -- tarif figé à la demande
  UNIQUE (request_id, test_id)
);

-- ---------------------------------------------------------------------
-- Demandes d'imagerie
-- ---------------------------------------------------------------------
CREATE TYPE imaging_status AS ENUM ('requested', 'scheduled', 'performed', 'reported', 'cancelled');

CREATE TABLE imaging_requests (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no       VARCHAR(20)    NOT NULL UNIQUE,        -- IMG-2026-000123
  facility_id      UUID           NOT NULL REFERENCES facilities(id),
  patient_id       UUID           NOT NULL REFERENCES patients(id),
  requested_by     UUID           NOT NULL REFERENCES staff(id),
  consultation_id  UUID REFERENCES consultations(id),
  stay_id          UUID,
  exam_id          UUID           NOT NULL REFERENCES imaging_exams(id),
  priority         order_priority NOT NULL DEFAULT 'routine',
  clinical_info    TEXT,
  price            NUMERIC(14,2)  NOT NULL CHECK (price >= 0),
  status           imaging_status NOT NULL DEFAULT 'requested',
  requested_at     TIMESTAMPTZ    NOT NULL DEFAULT now(),
  scheduled_at     TIMESTAMPTZ,
  performed_at     TIMESTAMPTZ,
  performed_by     UUID REFERENCES staff(id),
  cancelled_reason VARCHAR(255)
);
CREATE INDEX idx_img_req_patient ON imaging_requests (patient_id, requested_at DESC);
CREATE INDEX idx_img_req_pending ON imaging_requests (facility_id, scheduled_at)
  WHERE status IN ('requested', 'scheduled', 'performed');

CREATE TRIGGER trg_consult_upd BEFORE UPDATE ON consultations FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_presc_upd   BEFORE UPDATE ON prescriptions FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TRIGGER trg_consult_audit AFTER INSERT OR UPDATE OR DELETE ON consultations          FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_diag_audit    AFTER INSERT OR UPDATE OR DELETE ON consultation_diagnoses FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_presc_audit   AFTER INSERT OR UPDATE OR DELETE ON prescriptions          FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_cert_audit    AFTER INSERT OR UPDATE OR DELETE ON medical_certificates   FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 06 : Laboratoire (prélèvements, résultats, validation) et imagerie
-- Modules NestJS : laboratory / imaging
-- =====================================================================

-- ---------------------------------------------------------------------
-- Prélèvements / échantillons (étiquette code-barres)
-- ---------------------------------------------------------------------
CREATE TYPE sample_status AS ENUM ('collected', 'received', 'rejected', 'consumed');

CREATE TABLE lab_samples (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id        UUID          NOT NULL REFERENCES lab_requests(id),
  barcode           VARCHAR(40)   NOT NULL UNIQUE,
  specimen_type     specimen_type NOT NULL,
  status            sample_status NOT NULL DEFAULT 'collected',
  collected_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  collected_by      UUID REFERENCES staff(id),
  received_at       TIMESTAMPTZ,
  received_by       UUID REFERENCES staff(id),
  rejection_reason  VARCHAR(255),             -- échantillon non conforme -> nouveau prélèvement
  CONSTRAINT chk_sample_rejected CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL)
);
CREATE INDEX idx_samples_request ON lab_samples (request_id);

-- ---------------------------------------------------------------------
-- Résultats : une ligne par analyse (ou composant d'un bilan)
-- Les bornes de référence sont RECOPIÉES au moment de la saisie.
-- ---------------------------------------------------------------------
CREATE TYPE result_flag   AS ENUM ('normal', 'low', 'high', 'critical_low', 'critical_high', 'abnormal');
CREATE TYPE result_status AS ENUM ('entered', 'validated', 'corrected', 'cancelled');

CREATE TABLE lab_results (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_item_id  UUID          NOT NULL REFERENCES lab_request_items(id),
  test_id          UUID          NOT NULL REFERENCES lab_tests(id),   -- l'analyse ou le composant
  patient_id       UUID          NOT NULL REFERENCES patients(id),    -- dénormalisé (historique patient)
  sample_id        UUID REFERENCES lab_samples(id),
  value_numeric    NUMERIC(14,4),
  value_text       TEXT,
  unit             VARCHAR(30),
  ref_low          NUMERIC(12,4),
  ref_high         NUMERIC(12,4),
  ref_text         VARCHAR(100),
  flag             result_flag,
  status           result_status NOT NULL DEFAULT 'entered',
  comment          TEXT,
  entered_by       UUID          NOT NULL REFERENCES staff(id),
  entered_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  validated_by     UUID REFERENCES staff(id),          -- biologiste
  validated_at     TIMESTAMPTZ,
  replaces_id      UUID REFERENCES lab_results(id),    -- correction après validation
  prescriber_notified_at TIMESTAMPTZ,                  -- alerte hors normes envoyée
  CONSTRAINT chk_result_value     CHECK (value_numeric IS NOT NULL OR value_text IS NOT NULL),
  CONSTRAINT chk_result_validated CHECK (status <> 'validated' OR (validated_by IS NOT NULL AND validated_at IS NOT NULL))
);
CREATE INDEX idx_results_item    ON lab_results (request_item_id);
CREATE INDEX idx_results_patient ON lab_results (patient_id, test_id, entered_at DESC);   -- courbes d'évolution
CREATE INDEX idx_results_to_validate ON lab_results (entered_at) WHERE status = 'entered';
CREATE INDEX idx_results_critical ON lab_results (entered_at)
  WHERE flag IN ('critical_low', 'critical_high') AND prescriber_notified_at IS NULL;
-- Un seul résultat « en vigueur » par analyse demandée
CREATE UNIQUE INDEX uq_result_current ON lab_results (request_item_id, test_id)
  WHERE status IN ('entered', 'validated');

-- Règle « validateur différent du saisisseur » : contrôlée par l'application (paramétrable).

-- ---------------------------------------------------------------------
-- Comptes rendus d'imagerie (les images sont dans documents)
-- ---------------------------------------------------------------------
CREATE TABLE imaging_reports (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    UUID        NOT NULL UNIQUE REFERENCES imaging_requests(id),
  patient_id    UUID        NOT NULL REFERENCES patients(id),
  technique     TEXT,
  findings      TEXT        NOT NULL,       -- résultats / description
  conclusion    TEXT        NOT NULL,
  reported_by   UUID        NOT NULL REFERENCES staff(id),
  reported_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_final      BOOLEAN     NOT NULL DEFAULT false,
  finalized_at  TIMESTAMPTZ,
  dicom_study_uid VARCHAR(128),             -- préparation intégration PACS/DICOM (V2)
  CONSTRAINT chk_report_final CHECK (NOT is_final OR finalized_at IS NOT NULL)
);
CREATE INDEX idx_img_reports_patient ON imaging_reports (patient_id, reported_at DESC);

CREATE TRIGGER trg_results_audit     AFTER INSERT OR UPDATE OR DELETE ON lab_results     FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_img_reports_audit AFTER INSERT OR UPDATE OR DELETE ON imaging_reports FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 07 : Pharmacie — fournisseurs, commandes, stocks par lot,
--      mouvements, réservations, inventaires, dispensation
-- Module NestJS : pharmacy
--
-- Principe : stock_batches.qty_on_hand est la quantité courante ;
-- TOUTE variation passe par stock_movements (traçabilité par lot),
-- et un trigger applique le mouvement au lot. On ne met jamais à jour
-- qty_on_hand directement.
-- =====================================================================

CREATE TABLE suppliers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(20)  NOT NULL UNIQUE,
  name        VARCHAR(150) NOT NULL,
  contact     VARCHAR(150),
  phone       VARCHAR(30),
  email       CITEXT,
  address     TEXT,
  nif         VARCHAR(30),           -- identifiant fiscal
  stat        VARCHAR(30),           -- n° statistique
  is_active   BOOLEAN      NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Commandes fournisseurs
-- ---------------------------------------------------------------------
CREATE TYPE po_status AS ENUM ('draft', 'sent', 'partially_received', 'received', 'cancelled');

CREATE TABLE purchase_orders (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no     VARCHAR(20)   NOT NULL UNIQUE,         -- CMD-2026-000123
  facility_id  UUID          NOT NULL REFERENCES facilities(id),
  supplier_id  UUID          NOT NULL REFERENCES suppliers(id),
  status       po_status     NOT NULL DEFAULT 'draft',
  ordered_at   TIMESTAMPTZ,
  expected_at  DATE,
  total_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  notes        TEXT,
  created_by   UUID REFERENCES users(id),
  approved_by  UUID REFERENCES users(id),
  created_at   TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE TABLE purchase_order_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id  UUID          NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  drug_id            UUID          NOT NULL REFERENCES drugs(id),
  qty_ordered        INTEGER       NOT NULL CHECK (qty_ordered > 0),
  qty_received       INTEGER       NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_cost          NUMERIC(14,2) NOT NULL CHECK (unit_cost >= 0),
  UNIQUE (purchase_order_id, drug_id)
);

-- ---------------------------------------------------------------------
-- Lots en stock
-- ---------------------------------------------------------------------
CREATE TABLE stock_batches (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id    UUID          NOT NULL REFERENCES facilities(id),
  drug_id        UUID          NOT NULL REFERENCES drugs(id),
  batch_no       VARCHAR(50)   NOT NULL,
  expiry_date    DATE          NOT NULL,
  qty_on_hand    INTEGER       NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  qty_reserved   INTEGER       NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  unit_cost      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),   -- valorisation du stock
  supplier_id    UUID REFERENCES suppliers(id),
  po_line_id     UUID REFERENCES purchase_order_lines(id),
  received_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  is_quarantined BOOLEAN       NOT NULL DEFAULT false,   -- lot bloqué (rappel, doute qualité)
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT chk_batch_reserved CHECK (qty_reserved <= qty_on_hand),
  UNIQUE (facility_id, drug_id, batch_no)
);
-- Sortie FEFO (premier périmé, premier sorti)
CREATE INDEX idx_batches_fefo   ON stock_batches (facility_id, drug_id, expiry_date) WHERE qty_on_hand > 0 AND NOT is_quarantined;
CREATE INDEX idx_batches_expiry ON stock_batches (expiry_date) WHERE qty_on_hand > 0;

-- ---------------------------------------------------------------------
-- Mouvements de stock (journal, en ajout seul)
-- ---------------------------------------------------------------------
CREATE TYPE stock_movement_type AS ENUM (
  'receipt',             -- réception fournisseur              (+)
  'dispensation',        -- délivrance patient                 (-)
  'administration',      -- consommation service / hospitalisation (-)
  'return_patient',      -- retour patient                     (+)
  'return_supplier',     -- retour fournisseur                 (-)
  'transfer_in',         -- transfert entre sites              (+)
  'transfer_out',        --                                    (-)
  'expired_destruction', -- destruction périmés                (-)
  'loss',                -- casse, vol                         (-)
  'inventory_adjustment' -- écart d'inventaire                 (+/-)
);

CREATE TABLE stock_movements (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id        UUID                NOT NULL REFERENCES stock_batches(id),
  movement_type   stock_movement_type NOT NULL,
  quantity        INTEGER             NOT NULL CHECK (quantity <> 0),   -- signé : + entrée / - sortie
  reference_type  VARCHAR(40),        -- dispensation_line, purchase_order_line, inventory_line…
  reference_id    UUID,
  reason          VARCHAR(255),
  performed_by    UUID REFERENCES users(id),
  performed_at    TIMESTAMPTZ         NOT NULL DEFAULT now(),
  CONSTRAINT chk_movement_sign CHECK (
    (movement_type IN ('receipt', 'return_patient', 'transfer_in') AND quantity > 0) OR
    (movement_type IN ('dispensation', 'administration', 'return_supplier', 'transfer_out', 'expired_destruction', 'loss') AND quantity < 0) OR
    movement_type = 'inventory_adjustment'
  )
);
CREATE INDEX idx_movements_batch ON stock_movements (batch_id, performed_at);
CREATE INDEX idx_movements_ref   ON stock_movements (reference_type, reference_id);

-- Application du mouvement au lot (le CHECK qty_on_hand >= 0 empêche le stock négatif)
CREATE OR REPLACE FUNCTION fn_apply_stock_movement() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE stock_batches
     SET qty_on_hand = qty_on_hand + NEW.quantity
   WHERE id = NEW.batch_id;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_apply_stock_movement AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION fn_apply_stock_movement();

CREATE TRIGGER trg_movements_immutable BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION fn_audit_immutable();

-- ---------------------------------------------------------------------
-- Réservations (produits mis de côté pour une ordonnance en attente de paiement)
-- ---------------------------------------------------------------------
CREATE TYPE reservation_status AS ENUM ('active', 'consumed', 'released', 'expired');

CREATE TABLE stock_reservations (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id              UUID               NOT NULL REFERENCES stock_batches(id),
  prescription_line_id  UUID REFERENCES prescription_lines(id),
  quantity              INTEGER            NOT NULL CHECK (quantity > 0),
  status                reservation_status NOT NULL DEFAULT 'active',
  expires_at            TIMESTAMPTZ        NOT NULL DEFAULT now() + INTERVAL '24 hours',
  created_by            UUID REFERENCES users(id),
  created_at            TIMESTAMPTZ        NOT NULL DEFAULT now(),
  closed_at             TIMESTAMPTZ
);
CREATE INDEX idx_reservations_active ON stock_reservations (batch_id) WHERE status = 'active';

-- Maintient stock_batches.qty_reserved = somme des réservations actives
CREATE OR REPLACE FUNCTION fn_sync_reserved_qty() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_batch UUID := COALESCE(NEW.batch_id, OLD.batch_id);
BEGIN
  UPDATE stock_batches b
     SET qty_reserved = COALESCE((SELECT sum(quantity) FROM stock_reservations
                                   WHERE batch_id = v_batch AND status = 'active'), 0)
   WHERE b.id = v_batch;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_sync_reserved AFTER INSERT OR UPDATE OR DELETE ON stock_reservations
  FOR EACH ROW EXECUTE FUNCTION fn_sync_reserved_qty();

-- ---------------------------------------------------------------------
-- Inventaires
-- ---------------------------------------------------------------------
CREATE TYPE inventory_status AS ENUM ('in_progress', 'validated', 'cancelled');

CREATE TABLE inventories (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id   UUID             NOT NULL REFERENCES facilities(id),
  status        inventory_status NOT NULL DEFAULT 'in_progress',
  started_at    TIMESTAMPTZ      NOT NULL DEFAULT now(),
  validated_at  TIMESTAMPTZ,
  started_by    UUID REFERENCES users(id),
  validated_by  UUID REFERENCES users(id),
  notes         TEXT
);

CREATE TABLE inventory_lines (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inventory_id  UUID    NOT NULL REFERENCES inventories(id) ON DELETE CASCADE,
  batch_id      UUID    NOT NULL REFERENCES stock_batches(id),
  expected_qty  INTEGER NOT NULL,
  counted_qty   INTEGER CHECK (counted_qty >= 0),
  counted_by    UUID REFERENCES users(id),
  counted_at    TIMESTAMPTZ,
  UNIQUE (inventory_id, batch_id)
);

-- ---------------------------------------------------------------------
-- Dispensation (délivrance des médicaments au patient)
-- ---------------------------------------------------------------------
CREATE TYPE dispensation_status AS ENUM ('prepared', 'awaiting_payment', 'dispensed', 'cancelled');

CREATE TABLE dispensations (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispensation_no  VARCHAR(20)         NOT NULL UNIQUE,
  facility_id      UUID                NOT NULL REFERENCES facilities(id),
  patient_id       UUID REFERENCES patients(id),           -- NULL = vente libre au comptoir
  prescription_id  UUID REFERENCES prescriptions(id),
  pharmacist_id    UUID                NOT NULL REFERENCES staff(id),
  status           dispensation_status NOT NULL DEFAULT 'prepared',
  prepared_at      TIMESTAMPTZ         NOT NULL DEFAULT now(),
  dispensed_at     TIMESTAMPTZ,
  interaction_override_reason TEXT,
  notes            TEXT,
  CONSTRAINT chk_disp_done CHECK (status <> 'dispensed' OR dispensed_at IS NOT NULL)
);
CREATE INDEX idx_disp_patient ON dispensations (patient_id, prepared_at DESC);

CREATE TABLE dispensation_lines (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispensation_id       UUID          NOT NULL REFERENCES dispensations(id) ON DELETE CASCADE,
  prescription_line_id  UUID REFERENCES prescription_lines(id),
  drug_id               UUID          NOT NULL REFERENCES drugs(id),
  batch_id              UUID          NOT NULL REFERENCES stock_batches(id),
  quantity              INTEGER       NOT NULL CHECK (quantity > 0),
  unit_price            NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),   -- prix figé
  substituted_drug_id   UUID REFERENCES drugs(id),     -- médicament prescrit à l'origine si substitution
  CONSTRAINT chk_disp_subst CHECK (substituted_drug_id IS NULL OR substituted_drug_id <> drug_id)
);
CREATE INDEX idx_disp_lines ON dispensation_lines (dispensation_id);

CREATE TRIGGER trg_suppliers_upd BEFORE UPDATE ON suppliers       FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_po_upd        BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
CREATE TRIGGER trg_batches_upd   BEFORE UPDATE ON stock_batches   FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TRIGGER trg_disp_audit AFTER INSERT OR UPDATE OR DELETE ON dispensations FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 08 : Hospitalisation (chambres, lits, séjours, transferts)
--      et soins infirmiers (plan de soins, administration, transmissions)
-- Modules NestJS : hospitalization / nursing
-- =====================================================================

CREATE TYPE room_type  AS ENUM ('standard', 'double', 'private', 'vip', 'icu', 'maternity', 'pediatric', 'isolation', 'observation');
CREATE TYPE bed_status AS ENUM ('available', 'occupied', 'reserved', 'cleaning', 'maintenance', 'out_of_service');

CREATE TABLE rooms (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id    UUID          NOT NULL REFERENCES facilities(id),
  department_id  UUID REFERENCES departments(id),
  room_no        VARCHAR(20)   NOT NULL,
  room_type      room_type     NOT NULL DEFAULT 'standard',
  floor          VARCHAR(10),
  daily_act_id   UUID REFERENCES medical_acts(id),   -- tarif journalier (catégorie room_day)
  is_active      BOOLEAN       NOT NULL DEFAULT true,
  UNIQUE (facility_id, room_no)
);

CREATE TABLE beds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id     UUID        NOT NULL REFERENCES rooms(id),
  label       VARCHAR(20) NOT NULL,                   -- ex. 12-A
  status      bed_status  NOT NULL DEFAULT 'available',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (room_id, label)
);

-- ---------------------------------------------------------------------
-- Séjours (demande d'admission -> admission -> sortie)
-- Regroupe les tables « admissions » et « stays » du CDC.
-- ---------------------------------------------------------------------
CREATE TYPE stay_status    AS ENUM ('requested', 'admitted', 'discharged', 'cancelled');
CREATE TYPE admission_type AS ENUM ('scheduled', 'emergency', 'transfer_in', 'maternity');
CREATE TYPE discharge_type AS ENUM ('home', 'transfer_out', 'against_medical_advice', 'deceased', 'escaped');

CREATE TABLE stays (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stay_no              VARCHAR(20)    NOT NULL UNIQUE,       -- HOS-2026-000123
  facility_id          UUID           NOT NULL REFERENCES facilities(id),
  patient_id           UUID           NOT NULL REFERENCES patients(id),
  department_id        UUID REFERENCES departments(id),
  origin_consultation_id UUID REFERENCES consultations(id),  -- demande d'hospitalisation
  requested_by         UUID           NOT NULL REFERENCES staff(id),
  attending_doctor_id  UUID REFERENCES staff(id),            -- médecin responsable
  admission_type       admission_type NOT NULL DEFAULT 'scheduled',
  status               stay_status    NOT NULL DEFAULT 'requested',
  reason               TEXT           NOT NULL,
  requested_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),
  planned_admission_at TIMESTAMPTZ,
  admitted_at          TIMESTAMPTZ,
  admitted_by          UUID REFERENCES users(id),
  discharged_at        TIMESTAMPTZ,
  discharge_type       discharge_type,
  discharge_summary    TEXT,                                 -- lettre de sortie
  discharge_document_id UUID,
  discharged_by        UUID REFERENCES staff(id),
  created_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
  CONSTRAINT chk_stay_admitted   CHECK (status NOT IN ('admitted', 'discharged') OR admitted_at IS NOT NULL),
  CONSTRAINT chk_stay_discharged CHECK (status <> 'discharged' OR (discharged_at IS NOT NULL AND discharge_type IS NOT NULL)),
  CONSTRAINT chk_stay_dates      CHECK (discharged_at IS NULL OR discharged_at >= admitted_at)
);
CREATE INDEX idx_stays_patient ON stays (patient_id, admitted_at DESC);
CREATE INDEX idx_stays_current ON stays (facility_id, department_id) WHERE status = 'admitted';
-- Un patient ne peut avoir qu'un seul séjour en cours
CREATE UNIQUE INDEX uq_stays_one_active ON stays (patient_id) WHERE status IN ('requested', 'admitted');

-- FK différées vers stays (tables créées avant)
ALTER TABLE vitals           ADD CONSTRAINT fk_vitals_stay   FOREIGN KEY (stay_id) REFERENCES stays(id);
ALTER TABLE consultations    ADD CONSTRAINT fk_consult_stay  FOREIGN KEY (stay_id) REFERENCES stays(id);
ALTER TABLE prescriptions    ADD CONSTRAINT fk_presc_stay    FOREIGN KEY (stay_id) REFERENCES stays(id);
ALTER TABLE lab_requests     ADD CONSTRAINT fk_labreq_stay   FOREIGN KEY (stay_id) REFERENCES stays(id);
ALTER TABLE imaging_requests ADD CONSTRAINT fk_imgreq_stay   FOREIGN KEY (stay_id) REFERENCES stays(id);

-- ---------------------------------------------------------------------
-- Occupation des lits : historique des affectations (transferts internes)
-- Garantie en base : un lit n'est jamais occupé par deux séjours à la fois,
-- et un séjour n'occupe qu'un lit à la fois.
-- ---------------------------------------------------------------------
CREATE TABLE bed_assignments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stay_id     UUID        NOT NULL REFERENCES stays(id),
  bed_id      UUID        NOT NULL REFERENCES beds(id),
  start_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  end_at      TIMESTAMPTZ,
  reason      VARCHAR(255),                 -- motif du transfert
  assigned_by UUID REFERENCES users(id),
  CONSTRAINT chk_bed_assign_dates CHECK (end_at IS NULL OR end_at > start_at),
  CONSTRAINT excl_bed_double_booking EXCLUDE USING gist (
    bed_id WITH =, tstzrange(start_at, COALESCE(end_at, 'infinity')) WITH &&
  ),
  CONSTRAINT excl_stay_two_beds EXCLUDE USING gist (
    stay_id WITH =, tstzrange(start_at, COALESCE(end_at, 'infinity')) WITH &&
  )
);
CREATE INDEX idx_bed_assign_current ON bed_assignments (bed_id) WHERE end_at IS NULL;

-- Le statut du lit suit automatiquement les affectations
CREATE OR REPLACE FUNCTION fn_sync_bed_status() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.end_at IS NULL THEN
    UPDATE beds SET status = 'occupied', updated_at = now() WHERE id = NEW.bed_id;
  ELSIF TG_OP = 'UPDATE' AND OLD.end_at IS NULL AND NEW.end_at IS NOT NULL THEN
    UPDATE beds SET status = 'cleaning', updated_at = now() WHERE id = NEW.bed_id;   -- à nettoyer avant réutilisation
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_bed_status AFTER INSERT OR UPDATE ON bed_assignments
  FOR EACH ROW EXECUTE FUNCTION fn_sync_bed_status();

-- Accompagnants
CREATE TABLE stay_companions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stay_id       UUID         NOT NULL REFERENCES stays(id) ON DELETE CASCADE,
  full_name     VARCHAR(150) NOT NULL,
  relationship  VARCHAR(50),
  phone         VARCHAR(30),
  id_document   VARCHAR(50),
  is_overnight  BOOLEAN      NOT NULL DEFAULT false,      -- facturable selon politique
  start_date    DATE         NOT NULL DEFAULT CURRENT_DATE,
  end_date      DATE
);

-- =====================================================================
-- Soins infirmiers
-- =====================================================================

-- Plan de soins : actes infirmiers planifiés (pansement 2x/j, glycémie…)
CREATE TYPE care_item_status AS ENUM ('active', 'completed', 'stopped');

CREATE TABLE care_plan_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stay_id       UUID             NOT NULL REFERENCES stays(id),
  description   VARCHAR(255)     NOT NULL,
  act_id        UUID REFERENCES medical_acts(id),
  frequency     VARCHAR(50)      NOT NULL,      -- 2 fois/jour, toutes les 4 h
  start_at      TIMESTAMPTZ      NOT NULL DEFAULT now(),
  end_at        TIMESTAMPTZ,
  status        care_item_status NOT NULL DEFAULT 'active',
  prescribed_by UUID REFERENCES staff(id),
  created_at    TIMESTAMPTZ      NOT NULL DEFAULT now()
);
CREATE INDEX idx_care_plan_stay ON care_plan_items (stay_id) WHERE status = 'active';

-- Plan d'administration des médicaments (MAR) : une ligne par prise prévue
CREATE TYPE administration_status AS ENUM ('scheduled', 'given', 'refused', 'missed', 'held', 'not_available');

CREATE TABLE medication_administrations (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stay_id               UUID                  NOT NULL REFERENCES stays(id),
  patient_id            UUID                  NOT NULL REFERENCES patients(id),
  prescription_line_id  UUID                  NOT NULL REFERENCES prescription_lines(id),
  scheduled_at          TIMESTAMPTZ           NOT NULL,
  status                administration_status NOT NULL DEFAULT 'scheduled',
  administered_at       TIMESTAMPTZ,
  administered_by       UUID REFERENCES staff(id),
  dose_given            VARCHAR(50),
  route                 drug_route,
  batch_id              UUID REFERENCES stock_batches(id),
  patient_barcode_ok    BOOLEAN,            -- contrôle « 5 bons » par scan
  drug_barcode_ok       BOOLEAN,
  notes                 TEXT,               -- motif si refusé / non donné
  CONSTRAINT chk_admin_given CHECK (
    status <> 'given' OR (administered_at IS NOT NULL AND administered_by IS NOT NULL AND dose_given IS NOT NULL)),
  CONSTRAINT chk_admin_reason CHECK (status NOT IN ('refused', 'missed', 'held', 'not_available') OR notes IS NOT NULL)
);
CREATE INDEX idx_mar_due   ON medication_administrations (stay_id, scheduled_at) WHERE status = 'scheduled';
CREATE INDEX idx_mar_line  ON medication_administrations (prescription_line_id);

-- Actes infirmiers réalisés (facturables via medical_acts)
CREATE TABLE nursing_acts (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id         UUID         NOT NULL REFERENCES patients(id),
  stay_id            UUID REFERENCES stays(id),          -- NULL = soin ambulatoire
  care_plan_item_id  UUID REFERENCES care_plan_items(id),
  act_id             UUID REFERENCES medical_acts(id),
  description        VARCHAR(255) NOT NULL,
  nurse_id           UUID         NOT NULL REFERENCES staff(id),
  performed_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  notes              TEXT,
  is_billed          BOOLEAN      NOT NULL DEFAULT false
);
CREATE INDEX idx_nursing_acts_patient ON nursing_acts (patient_id, performed_at DESC);
CREATE INDEX idx_nursing_acts_unbilled ON nursing_acts (patient_id) WHERE NOT is_billed AND act_id IS NOT NULL;

-- Transmissions et observations infirmières (évolution, incidents)
CREATE TYPE nursing_note_type AS ENUM ('observation', 'handover', 'incident', 'alert');

CREATE TABLE nursing_notes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  UUID              NOT NULL REFERENCES patients(id),
  stay_id     UUID REFERENCES stays(id),
  author_id   UUID              NOT NULL REFERENCES staff(id),
  note_type   nursing_note_type NOT NULL DEFAULT 'observation',
  content     TEXT              NOT NULL,
  notify_doctor BOOLEAN         NOT NULL DEFAULT false,   -- signalement au médecin
  acknowledged_by UUID REFERENCES staff(id),
  acknowledged_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ       NOT NULL DEFAULT now()
);
CREATE INDEX idx_nursing_notes_stay ON nursing_notes (stay_id, created_at DESC);
CREATE INDEX idx_nursing_notes_pending ON nursing_notes (created_at) WHERE notify_doctor AND acknowledged_at IS NULL;

CREATE TRIGGER trg_stays_upd BEFORE UPDATE ON stays FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TRIGGER trg_stays_audit AFTER INSERT OR UPDATE OR DELETE ON stays                      FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_mar_audit   AFTER INSERT OR UPDATE OR DELETE ON medication_administrations FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 09 : Caisse et facturation — factures, devis, avoirs, paiements
--      multi-moyens (espèces, carte, MVola, Orange Money, Airtel Money),
--      sessions de caisse, tiers payant, dépenses
-- Module NestJS : billing
-- Montants en ariary (MGA), NUMERIC(14,2).
-- =====================================================================

CREATE TYPE invoice_kind   AS ENUM ('invoice', 'quote', 'credit_note');   -- facture, devis, avoir
CREATE TYPE invoice_status AS ENUM ('draft', 'issued', 'partially_paid', 'paid', 'cancelled');

CREATE TABLE invoices (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_no         VARCHAR(20)    NOT NULL UNIQUE,    -- FAC-2026-000123 / DEV-… / AVO-…
  kind               invoice_kind   NOT NULL DEFAULT 'invoice',
  facility_id        UUID           NOT NULL REFERENCES facilities(id),
  patient_id         UUID REFERENCES patients(id),      -- NULL possible : vente comptoir
  stay_id            UUID REFERENCES stays(id),         -- facturation du séjour au fil de l'eau
  patient_insurance_id UUID REFERENCES patient_insurances(id),
  credited_invoice_id UUID REFERENCES invoices(id),     -- facture d'origine d'un avoir
  status             invoice_status NOT NULL DEFAULT 'draft',
  subtotal           NUMERIC(14,2)  NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_amount    NUMERIC(14,2)  NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  total              NUMERIC(14,2)  NOT NULL DEFAULT 0 CHECK (total >= 0),
  insurer_share      NUMERIC(14,2)  NOT NULL DEFAULT 0 CHECK (insurer_share >= 0),  -- part assurance
  patient_share      NUMERIC(14,2)  NOT NULL DEFAULT 0 CHECK (patient_share >= 0),  -- part patient
  amount_paid        NUMERIC(14,2)  NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),    -- tenu à jour par trigger
  discount_reason    VARCHAR(255),
  discount_approved_by UUID REFERENCES users(id),
  issued_at          TIMESTAMPTZ,
  due_date           DATE,
  cancelled_at       TIMESTAMPTZ,
  cancel_reason      VARCHAR(255),
  notes              TEXT,
  created_by         UUID REFERENCES users(id),
  created_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ    NOT NULL DEFAULT now(),
  CONSTRAINT chk_inv_total    CHECK (total = subtotal - discount_amount),
  CONSTRAINT chk_inv_split    CHECK (insurer_share + patient_share = total),
  CONSTRAINT chk_inv_overpaid CHECK (amount_paid <= patient_share),
  CONSTRAINT chk_inv_issued   CHECK (status = 'draft' OR status = 'cancelled' OR issued_at IS NOT NULL),
  CONSTRAINT chk_inv_credit   CHECK ((kind = 'credit_note') = (credited_invoice_id IS NOT NULL)),
  CONSTRAINT chk_inv_cancel   CHECK (status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE INDEX idx_inv_patient ON invoices (patient_id, created_at DESC);
CREATE INDEX idx_inv_unpaid  ON invoices (facility_id, due_date) WHERE status IN ('issued', 'partially_paid');
CREATE INDEX idx_inv_stay    ON invoices (stay_id) WHERE stay_id IS NOT NULL;

CREATE TYPE billable_type AS ENUM ('consultation', 'act', 'drug', 'lab_test', 'imaging', 'room_day', 'nursing', 'other');

CREATE TABLE invoice_lines (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     UUID          NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  item_type      billable_type NOT NULL,
  -- Élément du catalogue facturé (medical_acts, drugs, lab_tests, imaging_exams)
  catalog_id     UUID,
  -- Événement à l'origine (consultation, dispensation_line, lab_request_item,
  -- imaging_request, nursing_act, bed_assignment…) : évite la double facturation
  source_type    VARCHAR(40),
  source_id      UUID,
  description    VARCHAR(255)  NOT NULL,          -- libellé figé
  quantity       NUMERIC(10,2) NOT NULL CHECK (quantity > 0),
  unit_price     NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),   -- prix figé
  discount_pct   NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  coverage_pct   NUMERIC(5,2)  NOT NULL DEFAULT 0 CHECK (coverage_pct BETWEEN 0 AND 100),  -- prise en charge
  line_total     NUMERIC(14,2) NOT NULL CHECK (line_total >= 0),
  CONSTRAINT chk_line_total CHECK (line_total = round(quantity * unit_price * (1 - discount_pct / 100), 2))
);
CREATE INDEX idx_inv_lines ON invoice_lines (invoice_id);
-- Un même événement ne peut être facturé deux fois sur des factures (hors devis/avoirs gérés applicativement)
CREATE INDEX idx_inv_lines_source ON invoice_lines (source_type, source_id) WHERE source_id IS NOT NULL;

-- ---------------------------------------------------------------------
-- Sessions de caisse (ouverture / clôture, rapprochement quotidien)
-- ---------------------------------------------------------------------
CREATE TYPE cash_session_status AS ENUM ('open', 'closed', 'validated');

CREATE TABLE cash_sessions (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id        UUID                NOT NULL REFERENCES facilities(id),
  cashier_id         UUID                NOT NULL REFERENCES users(id),
  register_label     VARCHAR(30)         NOT NULL DEFAULT 'CAISSE-1',
  status             cash_session_status NOT NULL DEFAULT 'open',
  opened_at          TIMESTAMPTZ         NOT NULL DEFAULT now(),
  opening_float      NUMERIC(14,2)       NOT NULL DEFAULT 0 CHECK (opening_float >= 0),   -- fond de caisse
  closed_at          TIMESTAMPTZ,
  expected_cash      NUMERIC(14,2),      -- calculé à la clôture
  declared_cash      NUMERIC(14,2),      -- compté par le caissier
  difference         NUMERIC(14,2) GENERATED ALWAYS AS (declared_cash - expected_cash) STORED,
  closing_notes      TEXT,
  validated_by       UUID REFERENCES users(id),     -- responsable financier
  validated_at       TIMESTAMPTZ,
  CONSTRAINT chk_session_closed CHECK (status = 'open' OR (closed_at IS NOT NULL AND declared_cash IS NOT NULL))
);
-- Un caissier n'a qu'une session ouverte à la fois
CREATE UNIQUE INDEX uq_cash_session_open ON cash_sessions (cashier_id) WHERE status = 'open';

-- ---------------------------------------------------------------------
-- Paiements (partiels et multiples autorisés)
-- ---------------------------------------------------------------------
CREATE TYPE payment_method AS ENUM ('cash', 'card', 'mvola', 'orange_money', 'airtel_money', 'bank_transfer', 'cheque');
CREATE TYPE payment_status AS ENUM ('pending', 'succeeded', 'failed', 'cancelled', 'refunded');

CREATE TABLE payments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_no       VARCHAR(20)    UNIQUE,              -- REC-2026-000123 (attribué si succès)
  invoice_id       UUID           NOT NULL REFERENCES invoices(id),
  cash_session_id  UUID REFERENCES cash_sessions(id),  -- NULL pour un paiement en ligne (portail)
  method           payment_method NOT NULL,
  amount           NUMERIC(14,2)  NOT NULL CHECK (amount > 0),
  status           payment_status NOT NULL DEFAULT 'pending',
  payer_phone      VARCHAR(30),                       -- numéro mobile money
  provider_ref     VARCHAR(100),                      -- id de transaction opérateur / terminal
  provider_payload JSONB,                             -- réponse brute de la passerelle
  idempotency_key  VARCHAR(100)   NOT NULL UNIQUE,    -- en-tête Idempotency-Key (CDC 9.1)
  received_by      UUID REFERENCES users(id),
  initiated_at     TIMESTAMPTZ    NOT NULL DEFAULT now(),
  paid_at          TIMESTAMPTZ,
  failure_reason   VARCHAR(255),
  CONSTRAINT chk_pay_mobile  CHECK (method NOT IN ('mvola', 'orange_money', 'airtel_money') OR payer_phone IS NOT NULL),
  CONSTRAINT chk_pay_success CHECK (status <> 'succeeded' OR paid_at IS NOT NULL),
  CONSTRAINT chk_pay_cash_session CHECK (method <> 'cash' OR cash_session_id IS NOT NULL)
);
CREATE INDEX idx_payments_invoice ON payments (invoice_id);
CREATE INDEX idx_payments_session ON payments (cash_session_id);
CREATE INDEX idx_payments_day     ON payments (paid_at, method) WHERE status = 'succeeded';
CREATE UNIQUE INDEX uq_payments_provider_ref ON payments (method, provider_ref) WHERE provider_ref IS NOT NULL;

-- Remboursements
CREATE TABLE refunds (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id       UUID           NOT NULL REFERENCES payments(id),
  credit_note_id   UUID REFERENCES invoices(id),
  cash_session_id  UUID REFERENCES cash_sessions(id),
  amount           NUMERIC(14,2)  NOT NULL CHECK (amount > 0),
  method           payment_method NOT NULL,
  reason           VARCHAR(255)   NOT NULL,
  approved_by      UUID           NOT NULL REFERENCES users(id),
  refunded_at      TIMESTAMPTZ    NOT NULL DEFAULT now(),
  provider_ref     VARCHAR(100)
);

-- Met à jour amount_paid et le statut de la facture à chaque paiement/remboursement
CREATE OR REPLACE FUNCTION fn_refresh_invoice_paid(p_invoice UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_paid NUMERIC(14,2);
BEGIN
  SELECT COALESCE((SELECT sum(amount) FROM payments WHERE invoice_id = p_invoice AND status IN ('succeeded', 'refunded')), 0)
       - COALESCE((SELECT sum(r.amount) FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.invoice_id = p_invoice), 0)
    INTO v_paid;

  UPDATE invoices
     SET amount_paid = v_paid,
         status = CASE
                    WHEN status IN ('draft', 'cancelled') OR kind <> 'invoice' THEN status
                    WHEN v_paid >= patient_share THEN 'paid'
                    WHEN v_paid > 0 THEN 'partially_paid'
                    ELSE 'issued'
                  END
   WHERE id = p_invoice;
END $$;

CREATE OR REPLACE FUNCTION fn_payment_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM fn_refresh_invoice_paid(COALESCE(NEW.invoice_id, OLD.invoice_id));
  RETURN NULL;
END $$;
CREATE TRIGGER trg_payment_changed AFTER INSERT OR UPDATE OF status, amount ON payments
  FOR EACH ROW EXECUTE FUNCTION fn_payment_changed();

CREATE OR REPLACE FUNCTION fn_refund_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM fn_refresh_invoice_paid((SELECT invoice_id FROM payments WHERE id = NEW.payment_id));
  RETURN NULL;
END $$;
CREATE TRIGGER trg_refund_changed AFTER INSERT ON refunds
  FOR EACH ROW EXECUTE FUNCTION fn_refund_changed();

-- Une facture émise n'est plus modifiable (on passe par un avoir)
CREATE OR REPLACE FUNCTION fn_invoice_lines_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_status invoice_status;
BEGIN
  SELECT status INTO v_status FROM invoices WHERE id = COALESCE(NEW.invoice_id, OLD.invoice_id);
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'Facture non brouillon : lignes non modifiables (émettre un avoir)';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER trg_invoice_lines_lock BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION fn_invoice_lines_lock();

-- ---------------------------------------------------------------------
-- Dépenses (KPI « dépenses » du reporting)
-- ---------------------------------------------------------------------
CREATE TYPE expense_category AS ENUM ('drug_purchase', 'consumables', 'salaries', 'utilities', 'rent', 'maintenance', 'equipment', 'taxes', 'other');

CREATE TABLE expenses (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facility_id        UUID             NOT NULL REFERENCES facilities(id),
  category           expense_category NOT NULL,
  amount             NUMERIC(14,2)    NOT NULL CHECK (amount > 0),
  expense_date       DATE             NOT NULL,
  description        VARCHAR(255)     NOT NULL,
  supplier_id        UUID REFERENCES suppliers(id),
  purchase_order_id  UUID REFERENCES purchase_orders(id),
  payment_method     payment_method,
  document_id        UUID,                       -- justificatif
  recorded_by        UUID REFERENCES users(id),
  created_at         TIMESTAMPTZ      NOT NULL DEFAULT now()
);
CREATE INDEX idx_expenses_date ON expenses (facility_id, expense_date);

CREATE TRIGGER trg_invoices_upd BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();

CREATE TRIGGER trg_invoices_audit AFTER INSERT OR UPDATE OR DELETE ON invoices      FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_payments_audit AFTER INSERT OR UPDATE OR DELETE ON payments      FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_refunds_audit  AFTER INSERT OR UPDATE OR DELETE ON refunds       FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
CREATE TRIGGER trg_sessions_audit AFTER INSERT OR UPDATE OR DELETE ON cash_sessions FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
-- =====================================================================
-- 10 : Fonctions transverses — gestion documentaire (S3) et
--      notifications multicanal (SMS, e-mail, push, WhatsApp)
-- =====================================================================

-- ---------------------------------------------------------------------
-- Documents : métadonnées en base, fichier chiffré dans le stockage S3
-- ---------------------------------------------------------------------
CREATE TYPE document_category AS ENUM (
  'prescription', 'certificate', 'lab_report', 'imaging_image', 'imaging_report',
  'discharge_letter', 'consent_form', 'id_document', 'insurance_card', 'invoice',
  'receipt', 'scan', 'signature', 'photo', 'other'
);

CREATE TABLE documents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category      document_category NOT NULL,
  patient_id    UUID REFERENCES patients(id),     -- rattachement au DME si applicable
  owner_type    VARCHAR(40),                      -- entité liée : consultation, imaging_report…
  owner_id      UUID,
  file_name     VARCHAR(255)  NOT NULL,
  mime_type     VARCHAR(100)  NOT NULL,
  size_bytes    BIGINT        NOT NULL CHECK (size_bytes > 0),
  storage_key   TEXT          NOT NULL UNIQUE,    -- clé de l'objet S3
  sha256        CHAR(64)      NOT NULL,           -- intégrité du fichier
  is_signed     BOOLEAN       NOT NULL DEFAULT false,
  uploaded_by   UUID REFERENCES users(id),
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ,
  CONSTRAINT chk_doc_owner CHECK ((owner_type IS NULL) = (owner_id IS NULL))
);
CREATE INDEX idx_documents_patient ON documents (patient_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_documents_owner   ON documents (owner_type, owner_id);

-- FK documentaires déclarées maintenant que la table existe
ALTER TABLE staff                ADD CONSTRAINT fk_staff_signature   FOREIGN KEY (signature_document_id) REFERENCES documents(id);
ALTER TABLE patients             ADD CONSTRAINT fk_patients_photo    FOREIGN KEY (photo_document_id)     REFERENCES documents(id);
ALTER TABLE patient_consents     ADD CONSTRAINT fk_consents_doc      FOREIGN KEY (document_id)           REFERENCES documents(id);
ALTER TABLE prescriptions        ADD CONSTRAINT fk_presc_doc         FOREIGN KEY (document_id)           REFERENCES documents(id);
ALTER TABLE medical_certificates ADD CONSTRAINT fk_cert_doc          FOREIGN KEY (document_id)           REFERENCES documents(id);
ALTER TABLE stays                ADD CONSTRAINT fk_stays_discharge   FOREIGN KEY (discharge_document_id) REFERENCES documents(id);
ALTER TABLE expenses             ADD CONSTRAINT fk_expenses_doc      FOREIGN KEY (document_id)           REFERENCES documents(id);

-- ---------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------
CREATE TYPE notification_channel AS ENUM ('sms', 'email', 'push', 'whatsapp', 'in_app');
CREATE TYPE notification_status  AS ENUM ('queued', 'sending', 'sent', 'delivered', 'failed', 'cancelled');

CREATE TABLE notification_templates (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        VARCHAR(60)          NOT NULL,   -- APPT_CONFIRMATION, APPT_REMINDER_24H, LAB_RESULT_READY…
  channel     notification_channel NOT NULL,
  language    VARCHAR(5)           NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'mg')),
  subject     VARCHAR(200),
  body        TEXT                 NOT NULL,   -- variables : {{patient.first_name}}, {{appointment.date}}
  is_active   BOOLEAN              NOT NULL DEFAULT true,
  updated_at  TIMESTAMPTZ          NOT NULL DEFAULT now(),
  UNIQUE (code, channel, language)
);

CREATE TABLE notifications (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel          notification_channel NOT NULL,
  template_code    VARCHAR(60),
  patient_id       UUID REFERENCES patients(id),
  user_id          UUID REFERENCES users(id),
  recipient        VARCHAR(200)         NOT NULL,   -- n° de téléphone, e-mail ou jeton push
  subject          VARCHAR(200),
  body             TEXT                 NOT NULL,   -- texte final envoyé
  related_type     VARCHAR(40),                     -- appointment, lab_request, invoice…
  related_id       UUID,
  status           notification_status  NOT NULL DEFAULT 'queued',
  scheduled_at     TIMESTAMPTZ          NOT NULL DEFAULT now(),   -- rappels planifiés
  attempts         SMALLINT             NOT NULL DEFAULT 0,
  last_attempt_at  TIMESTAMPTZ,
  sent_at          TIMESTAMPTZ,
  provider_ref     VARCHAR(100),
  error_message    TEXT,
  created_at       TIMESTAMPTZ          NOT NULL DEFAULT now(),
  CONSTRAINT chk_notif_target CHECK (patient_id IS NOT NULL OR user_id IS NOT NULL)
);
CREATE INDEX idx_notif_to_send ON notifications (scheduled_at) WHERE status = 'queued';
CREATE INDEX idx_notif_related ON notifications (related_type, related_id);
CREATE INDEX idx_notif_failed  ON notifications (created_at) WHERE status = 'failed';

-- Jetons push des appareils (PWA aujourd'hui, application mobile demain)
CREATE TABLE push_subscriptions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT        NOT NULL UNIQUE,
  keys        JSONB       NOT NULL,          -- p256dh / auth (Web Push)
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
-- =====================================================================
-- 11 : Reporting — vues pour les tableaux de bord et les alertes
-- Module NestJS : reporting
-- Les vues lourdes pourront devenir des vues matérialisées
-- rafraîchies la nuit (tableaux de bord « J+1 » du CDC).
-- =====================================================================

-- Stock disponible par médicament et par site + alerte de réapprovisionnement
CREATE VIEW v_drug_stock AS
SELECT
  b.facility_id,
  d.id                                          AS drug_id,
  d.code, d.name, d.dci, d.is_critical, d.reorder_level,
  COALESCE(sum(b.qty_on_hand)  FILTER (WHERE NOT b.is_quarantined AND b.expiry_date > CURRENT_DATE), 0) AS qty_on_hand,
  COALESCE(sum(b.qty_reserved) FILTER (WHERE NOT b.is_quarantined AND b.expiry_date > CURRENT_DATE), 0) AS qty_reserved,
  COALESCE(sum(b.qty_on_hand - b.qty_reserved) FILTER (WHERE NOT b.is_quarantined AND b.expiry_date > CURRENT_DATE), 0) AS qty_available,
  COALESCE(sum(b.qty_on_hand * b.unit_cost), 0) AS stock_value,
  min(b.expiry_date) FILTER (WHERE b.qty_on_hand > 0) AS next_expiry
FROM drugs d
JOIN stock_batches b ON b.drug_id = d.id
GROUP BY b.facility_id, d.id;

CREATE VIEW v_stock_alerts AS
SELECT facility_id, drug_id, code, name, qty_available, reorder_level, is_critical,
       CASE WHEN qty_available = 0 THEN 'rupture' ELSE 'sous_seuil' END AS alert_type
  FROM v_drug_stock
 WHERE qty_available <= reorder_level
UNION ALL
SELECT b.facility_id, b.drug_id, d.code, d.name, b.qty_on_hand, d.reorder_level, d.is_critical,
       CASE WHEN b.expiry_date <= CURRENT_DATE THEN 'perime' ELSE 'peremption_proche' END
  FROM stock_batches b JOIN drugs d ON d.id = b.drug_id
 WHERE b.qty_on_hand > 0 AND b.expiry_date <= CURRENT_DATE + INTERVAL '90 days';

-- Occupation des lits en temps réel
CREATE VIEW v_bed_occupancy AS
SELECT r.facility_id, r.department_id,
       count(*)                                         AS total_beds,
       count(*) FILTER (WHERE bd.status = 'occupied')   AS occupied_beds,
       count(*) FILTER (WHERE bd.status = 'available')  AS available_beds,
       round(100.0 * count(*) FILTER (WHERE bd.status = 'occupied')
             / NULLIF(count(*) FILTER (WHERE bd.status NOT IN ('maintenance', 'out_of_service')), 0), 1) AS occupancy_rate_pct
  FROM beds bd JOIN rooms r ON r.id = bd.room_id
 WHERE r.is_active
 GROUP BY r.facility_id, r.department_id;

-- Recettes par jour et par moyen de paiement (net des remboursements)
CREATE VIEW v_daily_revenue AS
SELECT i.facility_id,
       (p.paid_at AT TIME ZONE 'Indian/Antananarivo')::date AS day,
       p.method,
       count(*)      AS payments_count,
       sum(p.amount) AS amount
  FROM payments p JOIN invoices i ON i.id = p.invoice_id
 WHERE p.status IN ('succeeded', 'refunded')
 GROUP BY 1, 2, 3;

-- Activité par médecin et par jour
CREATE VIEW v_doctor_activity AS
SELECT c.facility_id, c.staff_id,
       (c.started_at AT TIME ZONE 'Indian/Antananarivo')::date AS day,
       count(*)                                     AS consultations,
       count(DISTINCT c.patient_id)                 AS patients,
       avg(c.closed_at - c.started_at)              AS avg_duration
  FROM consultations c
 WHERE c.status = 'closed'
 GROUP BY 1, 2, 3;

-- Pathologies les plus fréquentes (par mois)
CREATE VIEW v_top_diagnoses AS
SELECT date_trunc('month', d.created_at)::date AS month,
       d.icd10_code, i.label,
       count(*) AS occurrences
  FROM consultation_diagnoses d JOIN icd10_codes i ON i.code = d.icd10_code
 WHERE d.certainty IN ('probable', 'confirmed')
 GROUP BY 1, 2, 3;

-- Médicaments les plus prescrits (par mois)
CREATE VIEW v_top_prescribed_drugs AS
SELECT date_trunc('month', p.issued_at)::date AS month,
       l.drug_id, d.name, d.dci,
       count(*)        AS prescriptions,
       sum(l.quantity) AS total_quantity
  FROM prescription_lines l
  JOIN prescriptions p ON p.id = l.prescription_id AND p.status <> 'cancelled'
  JOIN drugs d ON d.id = l.drug_id
 GROUP BY 1, 2, 3, 4;

-- Délai de rendu laboratoire (demande -> validation)
CREATE VIEW v_lab_turnaround AS
SELECT facility_id,
       date_trunc('week', requested_at)::date AS week,
       priority,
       count(*)                               AS requests,
       avg(completed_at - requested_at)       AS avg_turnaround,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM completed_at - requested_at)) / 3600 AS p90_hours
  FROM lab_requests
 WHERE status = 'validated' AND completed_at IS NOT NULL
 GROUP BY 1, 2, 3;

-- Taux de no-show par mois
CREATE VIEW v_no_show_rate AS
SELECT facility_id,
       date_trunc('month', slot_start)::date AS month,
       count(*) FILTER (WHERE status IN ('completed', 'no_show', 'checked_in')) AS appointments_due,
       count(*) FILTER (WHERE status = 'no_show')                               AS no_shows,
       round(100.0 * count(*) FILTER (WHERE status = 'no_show')
             / NULLIF(count(*) FILTER (WHERE status IN ('completed', 'no_show', 'checked_in')), 0), 1) AS no_show_rate_pct
  FROM appointments
 WHERE slot_start < now()
 GROUP BY 1, 2;
-- =====================================================================
-- 20 : Données de référence — rôles, permissions et matrice RBAC
-- Reprend la matrice du CDC (section 10.1), complétée et détaillée.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Permissions atomiques (module:action)
-- ---------------------------------------------------------------------
INSERT INTO permissions (code, module, description) VALUES
  -- Patients & DME
  ('patients:read',          'patients',      'Rechercher et consulter l''identité des patients'),
  ('patients:create',        'patients',      'Créer un patient (et son DME)'),
  ('patients:update',        'patients',      'Modifier les données administratives'),
  ('patients:merge',         'patients',      'Fusionner des doublons'),
  ('records:read',           'patients',      'Consulter le dossier médical complet'),
  ('records:write',          'patients',      'Saisir allergies, antécédents'),
  ('vitals:write',           'patients',      'Saisir les paramètres vitaux'),
  -- Rendez-vous & file
  ('appointments:read',      'appointments',  'Consulter les agendas et RDV'),
  ('appointments:create',    'appointments',  'Créer un RDV'),
  ('appointments:update',    'appointments',  'Annuler / reporter / changer le statut'),
  ('appointments:validate',  'appointments',  'Valider les demandes des canaux indirects'),
  ('schedules:manage',       'appointments',  'Gérer les disponibilités et absences'),
  ('queue:read',             'queue',         'Voir les files d''attente'),
  ('queue:manage',           'queue',         'Créer des tickets, orienter, appeler, réaffecter'),
  -- Consultation
  ('consultations:read',     'consultations', 'Consulter les comptes rendus de consultation'),
  ('consultations:create',   'consultations', 'Ouvrir et saisir une consultation'),
  ('consultations:close',    'consultations', 'Clôturer une consultation'),
  ('prescriptions:create',   'consultations', 'Rédiger une ordonnance'),
  ('certificates:create',    'consultations', 'Établir un certificat'),
  -- Laboratoire
  ('lab:request',            'laboratory',    'Prescrire des analyses'),
  ('lab:read',               'laboratory',    'Consulter les demandes et résultats'),
  ('lab:collect',            'laboratory',    'Enregistrer les prélèvements'),
  ('lab:enter_results',      'laboratory',    'Saisir les résultats'),
  ('lab:validate',           'laboratory',    'Validation biologique'),
  -- Imagerie
  ('imaging:request',        'imaging',       'Prescrire un examen d''imagerie'),
  ('imaging:read',           'imaging',       'Consulter examens et comptes rendus'),
  ('imaging:perform',        'imaging',       'Planifier / réaliser l''examen, déposer les images'),
  ('imaging:report',         'imaging',       'Rédiger et valider le compte rendu'),
  -- Pharmacie
  ('pharmacy:read',          'pharmacy',      'Consulter catalogue et stocks'),
  ('pharmacy:dispense',      'pharmacy',      'Dispenser des médicaments'),
  ('pharmacy:stock_manage',  'pharmacy',      'Réceptions, ajustements, lots'),
  ('pharmacy:order',         'pharmacy',      'Commandes fournisseurs'),
  ('pharmacy:inventory',     'pharmacy',      'Réaliser et valider les inventaires'),
  -- Caisse
  ('billing:read',           'billing',       'Consulter factures et paiements'),
  ('billing:create',         'billing',       'Créer factures et devis'),
  ('billing:pay',            'billing',       'Encaisser'),
  ('billing:refund',         'billing',       'Rembourser / émettre un avoir'),
  ('billing:discount',       'billing',       'Accorder une remise'),
  ('billing:cash_close',     'billing',       'Clôturer sa session de caisse'),
  ('billing:cash_validate',  'billing',       'Valider les clôtures de caisse'),
  ('tariffs:manage',         'billing',       'Paramétrer les tarifs'),
  ('expenses:manage',        'billing',       'Saisir les dépenses'),
  -- Hospitalisation & soins
  ('hospital:read',          'hospitalization', 'Consulter séjours et plan des lits'),
  ('hospital:request',       'hospitalization', 'Demander une hospitalisation'),
  ('hospital:admit',         'hospitalization', 'Admettre et affecter un lit'),
  ('hospital:transfer',      'hospitalization', 'Transférer un patient de lit'),
  ('hospital:discharge',     'hospitalization', 'Prononcer la sortie'),
  ('nursing:read',           'nursing',       'Consulter plan de soins et administrations'),
  ('nursing:write',          'nursing',       'Saisir soins et transmissions'),
  ('nursing:administer',     'nursing',       'Tracer l''administration des médicaments'),
  -- Reporting
  ('reports:clinical',       'reporting',     'Tableaux de bord d''activité clinique (agrégés)'),
  ('reports:finance',        'reporting',     'Tableaux de bord financiers'),
  ('reports:pharmacy',       'reporting',     'Tableaux de bord pharmacie'),
  ('reports:own',            'reporting',     'Ses propres statistiques (médecin)'),
  ('reports:export',         'reporting',     'Exporter les rapports'),
  -- Administration
  ('admin:users',            'admin',         'Gérer les comptes'),
  ('admin:roles',            'admin',         'Gérer rôles et permissions'),
  ('admin:settings',         'admin',         'Paramétrage global et référentiels'),
  ('admin:backups',          'admin',         'Superviser les sauvegardes'),
  ('audit:read',             'admin',         'Consulter le journal d''audit'),
  -- Documents & portail
  ('documents:read',         'documents',     'Consulter les documents'),
  ('documents:upload',       'documents',     'Déposer des documents'),
  ('portal:self',            'portal',        'Espace patient : ses RDV, résultats autorisés, factures');

-- ---------------------------------------------------------------------
-- Rôles (les 10 acteurs du CDC + biologiste et radiologue séparés)
-- ---------------------------------------------------------------------
INSERT INTO roles (code, name, requires_mfa, is_system, description) VALUES
  ('PATIENT',        'Patient',                      false, true, 'Portail patient'),
  ('RECEPTIONIST',   'Réceptionniste / Accueil',     false, true, 'Accueil, RDV, orientation'),
  ('DOCTOR',         'Médecin',                      true,  true, 'Consultation, prescription'),
  ('NURSE',          'Infirmier(ère)',               false, true, 'Soins, constantes, administration'),
  ('PHARMACIST',     'Pharmacien(ne)',               false, true, 'Stocks et dispensation'),
  ('LAB_TECHNICIAN', 'Laborantin(e)',                false, true, 'Prélèvements, saisie des résultats'),
  ('BIOLOGIST',      'Biologiste',                   true,  true, 'Validation biologique'),
  ('RADIOLOGIST',    'Radiologue / Manipulateur',    false, true, 'Imagerie'),
  ('CASHIER',        'Caissier(ère)',                false, true, 'Facturation et encaissement'),
  ('FINANCE',        'Responsable financier',        true,  true, 'Contrôle financier, tarifs'),
  ('SYSADMIN',       'Administrateur système',       true,  true, 'Comptes, droits, paramétrage, audit'),
  ('DIRECTOR',       'Direction',                    true,  true, 'Pilotage, KPI agrégés');

-- ---------------------------------------------------------------------
-- Matrice rôle -> permissions
-- ---------------------------------------------------------------------
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM (VALUES
    ('PATIENT',        ARRAY['portal:self']),
    ('RECEPTIONIST',   ARRAY['patients:read','patients:create','patients:update',
                             'appointments:read','appointments:create','appointments:update','appointments:validate',
                             'queue:read','queue:manage','hospital:read','hospital:admit',
                             'billing:read','billing:create','billing:pay','billing:cash_close',
                             'documents:upload']),
    ('DOCTOR',         ARRAY['patients:read','patients:update','records:read','records:write','vitals:write',
                             'appointments:read','schedules:manage','queue:read','queue:manage',
                             'consultations:read','consultations:create','consultations:close',
                             'prescriptions:create','certificates:create',
                             'lab:request','lab:read','imaging:request','imaging:read',
                             'pharmacy:read','hospital:read','hospital:request','hospital:transfer','hospital:discharge',
                             'nursing:read','documents:read','documents:upload','reports:own']),
    ('NURSE',          ARRAY['patients:read','records:read','records:write','vitals:write',
                             'queue:read','consultations:read','lab:read','lab:collect','imaging:read',
                             'pharmacy:read','hospital:read','hospital:transfer',
                             'nursing:read','nursing:write','nursing:administer','documents:read']),
    ('PHARMACIST',     ARRAY['pharmacy:read','pharmacy:dispense','pharmacy:stock_manage','pharmacy:order','pharmacy:inventory',
                             'billing:read','billing:create','reports:pharmacy']),
    ('LAB_TECHNICIAN', ARRAY['lab:read','lab:collect','lab:enter_results','documents:upload']),
    ('BIOLOGIST',      ARRAY['lab:read','lab:collect','lab:enter_results','lab:validate','documents:read','documents:upload']),
    ('RADIOLOGIST',    ARRAY['imaging:read','imaging:perform','imaging:report','documents:read','documents:upload']),
    ('CASHIER',        ARRAY['patients:read','billing:read','billing:create','billing:pay','billing:cash_close']),
    ('FINANCE',        ARRAY['billing:read','billing:refund','billing:discount','billing:cash_validate',
                             'tariffs:manage','expenses:manage','reports:finance','reports:export']),
    ('SYSADMIN',       ARRAY['patients:read','patients:merge','appointments:read','schedules:manage',
                             'admin:users','admin:roles','admin:settings','admin:backups','audit:read',
                             'reports:clinical','reports:finance','reports:pharmacy','reports:export']),
    ('DIRECTOR',       ARRAY['reports:clinical','reports:finance','reports:pharmacy','reports:export','hospital:read'])
  ) AS m(role_code, perms)
  JOIN roles r ON r.code = m.role_code
  CROSS JOIN LATERAL unnest(m.perms) AS perm_code
  JOIN permissions p ON p.code = perm_code;

-- ---------------------------------------------------------------------
-- Modèles de notifications de base
-- ---------------------------------------------------------------------
INSERT INTO notification_templates (code, channel, language, subject, body) VALUES
  ('APPT_CONFIRMATION', 'sms', 'fr', NULL,
   'Centre Médical Mahavelogno : RDV confirmé le {{appointment.date}} à {{appointment.time}} avec {{doctor.name}}. Annulation : {{clinic.phone}}'),
  -- Version malgache : à faire relire par un locuteur natif avant mise en production
  ('APPT_CONFIRMATION', 'sms', 'mg', NULL,
   'Centre Médical Mahavelogno : voamarina ny fotoana {{appointment.date}} amin''ny {{appointment.time}} miaraka amin''i {{doctor.name}}. Fanafoanana : {{clinic.phone}}'),
  ('APPT_REMINDER_24H', 'sms', 'mg', NULL,
   'Fampahatsiahivana : fotoana rahampitso amin''ny {{appointment.time}} ao amin''ny Centre Médical Mahavelogno miaraka amin''i {{doctor.name}}.'),
  ('APPT_REMINDER_24H', 'sms', 'fr', NULL,
   'Rappel : RDV demain {{appointment.time}} au Centre Médical Mahavelogno avec {{doctor.name}}.'),
  ('LAB_RESULT_READY', 'sms', 'fr', NULL,
   'Vos résultats d''analyses sont disponibles. Consultez votre espace patient ou votre médecin.'),
  ('PAYMENT_RECEIPT', 'sms', 'fr', NULL,
   'Paiement de {{payment.amount}} Ar reçu (reçu {{payment.receipt_no}}). Merci.');

-- =====================================================================
-- Audit des rendez-vous, agendas et file d'attente (mise à jour 002)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_appointments_audit ON appointments;
CREATE TRIGGER trg_appointments_audit AFTER INSERT OR UPDATE OR DELETE ON appointments
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_waitlist_audit ON appointment_waitlist;
CREATE TRIGGER trg_waitlist_audit AFTER INSERT OR UPDATE OR DELETE ON appointment_waitlist
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_queue_tickets_audit ON queue_tickets;
CREATE TRIGGER trg_queue_tickets_audit AFTER INSERT OR UPDATE OR DELETE ON queue_tickets
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_staff_schedules_audit ON staff_schedules;
CREATE TRIGGER trg_staff_schedules_audit AFTER INSERT OR UPDATE OR DELETE ON staff_schedules
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_staff_absences_audit ON staff_absences;
CREATE TRIGGER trg_staff_absences_audit AFTER INSERT OR UPDATE OR DELETE ON staff_absences
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();


-- =====================================================================
-- Audit de la consultation (mise à jour 003)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_presc_lines_audit ON prescription_lines;
CREATE TRIGGER trg_presc_lines_audit AFTER INSERT OR UPDATE OR DELETE ON prescription_lines
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_lab_requests_audit ON lab_requests;
CREATE TRIGGER trg_lab_requests_audit AFTER INSERT OR UPDATE OR DELETE ON lab_requests
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_lab_items_audit ON lab_request_items;
CREATE TRIGGER trg_lab_items_audit AFTER INSERT OR UPDATE OR DELETE ON lab_request_items
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_imaging_requests_audit ON imaging_requests;
CREATE TRIGGER trg_imaging_requests_audit AFTER INSERT OR UPDATE OR DELETE ON imaging_requests
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_addenda_audit ON consultation_addenda;
CREATE TRIGGER trg_addenda_audit AFTER INSERT OR UPDATE OR DELETE ON consultation_addenda
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- =====================================================================
-- Laboratoire et imagerie (mise à jour 004)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_samples_audit ON lab_samples;
CREATE TRIGGER trg_samples_audit AFTER INSERT OR UPDATE OR DELETE ON lab_samples
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Validation biologique : le validateur doit être différent de la personne qui a saisi
-- (mettre 'false' pour un laboratoire avec une seule personne)
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'lab.validator_must_differ', 'true'::jsonb,
       'Laboratoire : la validation doit être faite par une autre personne que la saisie'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'lab.validator_must_differ');

-- SMS : résultats et examens d'imagerie
INSERT INTO notification_templates (code, channel, language, subject, body) VALUES
  ('LAB_RESULT_READY', 'sms', 'mg', NULL,
   'Centre Médical Mahavelogno : vonona ny valin''ny fitiliana nataonao. Mifandraisa amin''ny dokotera.'),
  ('IMG_APPOINTMENT', 'sms', 'fr', NULL,
   'Centre Médical Mahavelogno : {{exam.name}} le {{exam.date}} à {{exam.time}}. {{exam.preparation}}'),
  ('IMG_APPOINTMENT', 'sms', 'mg', NULL,
   'Centre Médical Mahavelogno : {{exam.name}} ny {{exam.date}} amin''ny {{exam.time}}. {{exam.preparation}}'),
  ('IMG_RESULT_READY', 'sms', 'fr', NULL,
   'Centre Médical Mahavelogno : le compte rendu de votre examen ({{exam.name}}) est disponible auprès de votre médecin.'),
  ('IMG_RESULT_READY', 'sms', 'mg', NULL,
   'Centre Médical Mahavelogno : vonona ny valin''ny fizahana ({{exam.name}}). Mifandraisa amin''ny dokotera.')
ON CONFLICT (code, channel, language) DO NOTHING;

-- =====================================================================
-- Pharmacie (mise à jour 005)
-- =====================================================================
-- Réservation liée à la ligne de délivrance préparée (libérée ou consommée avec elle)
ALTER TABLE stock_reservations
  ADD COLUMN IF NOT EXISTS dispensation_line_id UUID REFERENCES dispensation_lines(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_reservations_disp_line ON stock_reservations (dispensation_line_id);

-- Audit : lignes de délivrance, et changements importants des lots
-- (création, blocage, péremption, prix ; les quantités sont déjà tracées par stock_movements)
DROP TRIGGER IF EXISTS trg_disp_lines_audit ON dispensation_lines;
CREATE TRIGGER trg_disp_lines_audit AFTER INSERT OR UPDATE OR DELETE ON dispensation_lines
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

DROP TRIGGER IF EXISTS trg_batches_audit ON stock_batches;
CREATE TRIGGER trg_batches_audit
  AFTER INSERT OR DELETE OR UPDATE OF batch_no, expiry_date, is_quarantined, unit_cost ON stock_batches
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Durée de mise de côté d'une ordonnance préparée (en heures)
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'pharmacy.reservation_hours', '24'::jsonb,
       'Pharmacie : durée pendant laquelle les médicaments préparés restent mis de côté'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'pharmacy.reservation_hours');

-- =====================================================================
-- Caisse et facturation (mise à jour 006)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_invoice_lines_audit ON invoice_lines;
CREATE TRIGGER trg_invoice_lines_audit AFTER INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Pharmacie : le patient paie à la caisse avant de recevoir ses médicaments
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'pharmacy.payment_before_dispensing', 'true'::jsonb,
       'Pharmacie : une facture est émise à la préparation et la remise exige qu''elle soit payée'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'pharmacy.payment_before_dispensing');

-- Caisse : écart de caisse au-delà duquel la clôture exige une explication (en ariary)
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'billing.cash_difference_tolerance', '1000'::jsonb,
       'Caisse : écart toléré à la clôture sans explication (Ar)'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'billing.cash_difference_tolerance');

-- =====================================================================
-- Hospitalisation et soins (mise à jour 007)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_bed_assign_audit ON bed_assignments;
CREATE TRIGGER trg_bed_assign_audit AFTER INSERT OR UPDATE OR DELETE ON bed_assignments
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_beds_audit ON beds;
CREATE TRIGGER trg_beds_audit AFTER UPDATE OF status ON beds
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_care_plan_audit ON care_plan_items;
CREATE TRIGGER trg_care_plan_audit AFTER INSERT OR UPDATE OR DELETE ON care_plan_items
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_nursing_acts_audit ON nursing_acts;
CREATE TRIGGER trg_nursing_acts_audit AFTER INSERT OR UPDATE OR DELETE ON nursing_acts
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_nursing_notes_audit ON nursing_notes;
CREATE TRIGGER trg_nursing_notes_audit AFTER INSERT OR UPDATE OR DELETE ON nursing_notes
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Heures d'administration selon le nombre de prises par jour (heure de Madagascar)
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'hospital.administration_times',
       '{"1": ["08:00"], "2": ["08:00", "20:00"], "3": ["08:00", "14:00", "20:00"], "4": ["06:00", "12:00", "18:00", "00:00"]}'::jsonb,
       'Hospitalisation : heures des prises selon le nombre de prises par jour (au-delà : toutes les 24/n heures dès 08:00)'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'hospital.administration_times');

-- Une prise peut être donnée au plus tôt N minutes avant l'heure prévue
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'hospital.early_administration_minutes', '60'::jsonb,
       'Hospitalisation : avance maximale pour donner une prise (minutes)'
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'hospital.early_administration_minutes');

-- =====================================================================
-- Administration et audit (mise à jour 008)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_settings_audit ON settings;
CREATE TRIGGER trg_settings_audit AFTER INSERT OR UPDATE OR DELETE ON settings
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_roles_audit ON roles;
CREATE TRIGGER trg_roles_audit AFTER INSERT OR UPDATE OR DELETE ON roles
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_staff_audit ON staff;
CREATE TRIGGER trg_staff_audit AFTER INSERT OR UPDATE OR DELETE ON staff
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_insurers_audit ON insurers;
CREATE TRIGGER trg_insurers_audit AFTER INSERT OR UPDATE OR DELETE ON insurers
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_rooms_audit ON rooms;
CREATE TRIGGER trg_rooms_audit AFTER INSERT OR UPDATE OR DELETE ON rooms
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_lab_tests_audit ON lab_tests;
CREATE TRIGGER trg_lab_tests_audit AFTER INSERT OR UPDATE OR DELETE ON lab_tests
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_imaging_exams_audit ON imaging_exams;
CREATE TRIGGER trg_imaging_exams_audit AFTER INSERT OR UPDATE OR DELETE ON imaging_exams
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Recherche par période dans le journal d'audit (les index par utilisateur et par patient existent déjà)
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs (occurred_at DESC);

-- =====================================================================
-- Documents et scellement du journal d'audit (mise à jour 009)
-- =====================================================================
DROP TRIGGER IF EXISTS trg_documents_audit ON documents;
CREATE TRIGGER trg_documents_audit AFTER INSERT OR UPDATE OR DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Scellement du journal d'audit : chaque sceau couvre une tranche de traces et
-- contient l'empreinte du sceau précédent (chaîne). Supprimer ou modifier une
-- trace scellée, même directement en base, casse la chaîne et se voit à la vérification.
CREATE TABLE IF NOT EXISTS audit_seals (
  id              BIGSERIAL    PRIMARY KEY,
  sealed_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  first_log_id    BIGINT       NOT NULL,
  last_log_id     BIGINT       NOT NULL,
  row_count       INT          NOT NULL,
  rows_hash       CHAR(64)     NOT NULL,
  prev_seal_hash  CHAR(64),
  seal_hash       CHAR(64)     NOT NULL UNIQUE,
  CONSTRAINT chk_seal_range CHECK (last_log_id >= first_log_id)
);
DROP TRIGGER IF EXISTS trg_seals_no_update ON audit_seals;
CREATE TRIGGER trg_seals_no_update BEFORE UPDATE OR DELETE ON audit_seals
  FOR EACH ROW EXECUTE FUNCTION fn_audit_immutable();
DROP TRIGGER IF EXISTS trg_seals_no_truncate ON audit_seals;
CREATE TRIGGER trg_seals_no_truncate BEFORE TRUNCATE ON audit_seals
  FOR EACH STATEMENT EXECUTE FUNCTION fn_audit_immutable();

-- Empreinte SHA-256 d'une tranche de traces (même calcul au scellement et à la vérification)
CREATE OR REPLACE FUNCTION fn_audit_rows_hash(p_first BIGINT, p_last BIGINT)
RETURNS TABLE (row_count INT, rows_hash TEXT) LANGUAGE sql STABLE AS $$
  SELECT count(*)::int,
         encode(sha256(convert_to(coalesce(string_agg(
           concat_ws('|', id, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), user_id, action, entity,
                     entity_id, patient_id, purpose, host(ip), user_agent, request_id, old_values::text, new_values::text),
           E'\n' ORDER BY id), ''), 'UTF8')), 'hex')
  FROM audit_logs WHERE id BETWEEN p_first AND p_last
$$;

-- Scelle les traces pas encore scellées (plus anciennes que p_margin) ; renvoie le sceau, ou rien
CREATE OR REPLACE FUNCTION fn_audit_seal(p_margin INTERVAL DEFAULT '5 minutes')
RETURNS SETOF audit_seals LANGUAGE plpgsql AS $$
DECLARE
  v_last BIGINT; v_prev CHAR(64); v_from BIGINT; v_to BIGINT; v_n INT; v_h TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_seal'));
  SELECT last_log_id, seal_hash INTO v_last, v_prev FROM audit_seals ORDER BY id DESC LIMIT 1;
  v_from := COALESCE(v_last, 0) + 1;
  SELECT max(id) INTO v_to FROM audit_logs WHERE id >= v_from AND occurred_at < now() - p_margin;
  IF v_to IS NULL THEN RETURN; END IF;
  SELECT h.row_count, h.rows_hash INTO v_n, v_h FROM fn_audit_rows_hash(v_from, v_to) h;
  RETURN QUERY
  INSERT INTO audit_seals (first_log_id, last_log_id, row_count, rows_hash, prev_seal_hash, seal_hash)
  VALUES (v_from, v_to, v_n, v_h, v_prev,
          encode(sha256(convert_to(concat_ws('|', COALESCE(v_prev, ''), v_from, v_to, v_n, v_h), 'UTF8')), 'hex'))
  RETURNING *;
END $$;

-- =====================================================================
-- Mise à jour 010 : envoi réel des SMS et e-mails, recherche globale
--  - suivi d'envoi (nombre de SMS facturés, date de réception) ;
--  - permission de supervision des messages ;
--  - réglages : heures de silence, accents, plafond journalier, coût ;
--  - modèles d'e-mails en français et en malgache ;
--  - audit des modèles de messages ;
--  - index de recherche sans accents (patients, personnel).
--
-- À exécuter UNE FOIS dans pgAdmin (Query Tool, base mahavelogno, F5).
-- Sans effet si elle a déjà été appliquée.
-- Ensuite : npx prisma generate (deux colonnes ajoutées à notifications).
-- =====================================================================

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS segments     SMALLINT;      -- nombre de SMS facturés
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;   -- accusé de réception de l'opérateur
CREATE INDEX IF NOT EXISTS idx_notif_provider_ref ON notifications (provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notif_channel_time ON notifications (channel, created_at);
-- Messages déjà envoyés avant cette mise à jour : nombre de SMS facturés estimé
UPDATE notifications SET segments = CASE WHEN length(body) <= 160 THEN 1 ELSE ceil(length(body) / 153.0)::int END
 WHERE channel = 'sms' AND status IN ('sent', 'delivered') AND segments IS NULL;

-- Supervision des messages (liste, relance, annulation, envoi de test)
INSERT INTO permissions (code, module, description)
VALUES ('notifications:manage', 'admin', 'Superviser les SMS et e-mails : liste, relance, annulation, envoi de test')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'notifications:manage'
 WHERE r.code IN ('SYSADMIN', 'DIRECTOR', 'RECEPTIONIST')
ON CONFLICT DO NOTHING;

-- Réglages par défaut (modifiables dans l'administration)
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, v.key, v.value::jsonb, v.description
  FROM (VALUES
    ('notifications.quiet_hours', '{"enabled": true, "start": "20:00", "end": "07:00"}', 'Aucun SMS ni e-mail aux patients pendant ces heures (heure de Madagascar)'),
    ('notifications.max_attempts', '5', 'Nombre d''essais avant de déclarer un message en échec'),
    ('sms.strip_accents', 'true', 'Retirer les accents des SMS (un SMS sans accent tient en 160 caractères au lieu de 70)'),
    ('sms.daily_limit', '500', 'Nombre maximal de SMS envoyés par jour (garde-fou)'),
    ('sms.unit_cost', '80', 'Coût estimé d''un SMS, en Ariary (statistiques)')
  ) AS v(key, value, description)
 WHERE NOT EXISTS (SELECT 1 FROM settings s WHERE s.facility_id IS NULL AND s.key = v.key);

-- Modèles d'e-mails (le texte est mis en page automatiquement)
INSERT INTO notification_templates (code, channel, language, subject, body) VALUES
  ('APPT_CONFIRMATION', 'email', 'fr', 'Votre rendez-vous du {{appointment.date}} est confirmé',
   E'Bonjour {{patient.name}},\n\nVotre rendez-vous au Centre Médical Mahavelogno est confirmé :\n{{appointment.date}} à {{appointment.time}}, avec {{doctor.name}}.\n\nMerci d''arriver 15 minutes à l''avance avec votre carnet de santé et vos derniers résultats.\nPour annuler ou déplacer ce rendez-vous : {{clinic.phone}}.\n\nCentre Médical Mahavelogno'),
  ('APPT_CONFIRMATION', 'email', 'mg', 'Voamarina ny fotoanao amin''ny {{appointment.date}}',
   E'Manao ahoana {{patient.name}},\n\nVoamarina ny fotoanao ao amin''ny Centre Médical Mahavelogno :\n{{appointment.date}} amin''ny {{appointment.time}}, miaraka amin''i {{doctor.name}}.\n\nMba tongava 15 minitra mialoha, mitondra ny bokin''ny fahasalamanao sy ny valin''ny fitiliana farany.\nRaha hanafoana na hanova ny fotoana : {{clinic.phone}}.\n\nCentre Médical Mahavelogno'),
  ('APPT_REMINDER_24H', 'email', 'fr', 'Rappel : rendez-vous demain à {{appointment.time}}',
   E'Bonjour {{patient.name}},\n\nNous vous rappelons votre rendez-vous de demain, {{appointment.date}} à {{appointment.time}}, avec {{doctor.name}}.\n\nEn cas d''empêchement, merci de nous prévenir : {{clinic.phone}}.\n\nCentre Médical Mahavelogno'),
  ('APPT_REMINDER_24H', 'email', 'mg', 'Fampahatsiahivana : fotoana rahampitso amin''ny {{appointment.time}}',
   E'Manao ahoana {{patient.name}},\n\nMampahatsiahy anao ny fotoanao rahampitso izahay, {{appointment.date}} amin''ny {{appointment.time}}, miaraka amin''i {{doctor.name}}.\n\nRaha tsy afaka tonga ianao, ampahafantaro anay : {{clinic.phone}}.\n\nCentre Médical Mahavelogno'),
  ('IMG_APPOINTMENT', 'email', 'fr', 'Votre examen d''imagerie du {{exam.date}}',
   E'Bonjour {{patient.name}},\n\nVotre examen ({{exam.name}}) est prévu le {{exam.date}} à {{exam.time}} au Centre Médical Mahavelogno.\n\nPréparation : {{exam.preparation}}\n\nPour toute question : {{clinic.phone}}.\n\nCentre Médical Mahavelogno'),
  ('IMG_APPOINTMENT', 'email', 'mg', 'Ny fizahana ataonao amin''ny {{exam.date}}',
   E'Manao ahoana {{patient.name}},\n\nNy fizahana ({{exam.name}}) dia amin''ny {{exam.date}} amin''ny {{exam.time}} ao amin''ny Centre Médical Mahavelogno.\n\nFanomanana : {{exam.preparation}}\n\nRaha misy fanontaniana : {{clinic.phone}}.\n\nCentre Médical Mahavelogno'),
  ('IMG_RESULT_READY', 'email', 'fr', 'Le compte rendu de votre examen est disponible',
   E'Bonjour {{patient.name}},\n\nLe compte rendu de votre examen ({{exam.name}}) est disponible auprès de votre médecin.\nPour des raisons de confidentialité, il n''est pas joint à ce message.\n\nCentre Médical Mahavelogno — {{clinic.phone}}'),
  ('IMG_RESULT_READY', 'email', 'mg', 'Vonona ny valin''ny fizahana nataonao',
   E'Manao ahoana {{patient.name}},\n\nVonona ny valin''ny fizahana nataonao ({{exam.name}}). Mifandraisa amin''ny dokotera.\nNoho ny tsiambaratelo, tsy ampiarahina amin''ity mailaka ity izany.\n\nCentre Médical Mahavelogno — {{clinic.phone}}'),
  ('LAB_RESULT_READY', 'email', 'fr', 'Vos résultats d''analyses sont disponibles',
   E'Bonjour {{patient.name}},\n\nVos résultats d''analyses (demande {{request.no}}) sont disponibles auprès de votre médecin.\nPour des raisons de confidentialité, ils ne sont pas joints à ce message.\n\nCentre Médical Mahavelogno — {{clinic.phone}}'),
  ('LAB_RESULT_READY', 'email', 'mg', 'Vonona ny valin''ny fitiliana nataonao',
   E'Manao ahoana {{patient.name}},\n\nVonona ny valin''ny fitiliana nataonao (laharana {{request.no}}). Mifandraisa amin''ny dokotera.\nNoho ny tsiambaratelo, tsy ampiarahina amin''ity mailaka ity izany.\n\nCentre Médical Mahavelogno — {{clinic.phone}}'),
  ('PAYMENT_RECEIPT', 'email', 'fr', 'Votre reçu de paiement {{payment.receipt_no}}',
   E'Bonjour {{patient.name}},\n\nNous avons bien reçu votre paiement de {{payment.amount}} Ar (reçu {{payment.receipt_no}}, facture {{invoice.no}}).\nVous trouverez le reçu en pièce jointe.\n\nMerci de votre confiance.\nCentre Médical Mahavelogno'),
  ('PAYMENT_RECEIPT', 'email', 'mg', 'Ny tapakilan''ny fandoavanao {{payment.receipt_no}}',
   E'Manao ahoana {{patient.name}},\n\nVoaray ny fandoavanao {{payment.amount}} Ar (tapakila {{payment.receipt_no}}, faktiora {{invoice.no}}).\nAo amin''ity mailaka ity ny tapakila.\n\nMisaotra anao nitoky anay.\nCentre Médical Mahavelogno')
ON CONFLICT (code, channel, language) DO NOTHING;

DROP TRIGGER IF EXISTS trg_notification_templates_audit ON notification_templates;
CREATE TRIGGER trg_notification_templates_audit AFTER INSERT OR UPDATE OR DELETE ON notification_templates
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

-- Recherche sans accents : « rakotobe » trouve « RAKOTOBÉ »
CREATE OR REPLACE FUNCTION f_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

CREATE INDEX IF NOT EXISTS idx_patients_search_trgm ON patients
  USING gin (lower(f_unaccent(last_name || ' ' || first_name)) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_staff_search_trgm ON staff
  USING gin (lower(f_unaccent(last_name || ' ' || first_name)) gin_trgm_ops);

SELECT 'Mise à jour 010 appliquée' AS resultat;

-- =====================================================================
-- Mise à jour 011 : approvisionnement
--  - commandes fournisseurs : validation (date), référence fournisseur ;
--  - délai de livraison habituel de chaque fournisseur ;
--  - inventaires numérotés (INV-2026-000001), justification par ligne ;
--  - permission « valider les achats » (responsable financier, direction) ;
--  - réglages : seuil de validation des commandes et des écarts d'inventaire,
--    nombre de jours de stock visé ;
--  - modèle d'e-mail du bon de commande ;
--  - audit des commandes, inventaires et fournisseurs.
--
-- À exécuter UNE FOIS dans pgAdmin (Query Tool, base mahavelogno, F5).
-- Sans effet si elle a déjà été appliquée.
-- Ensuite : npx prisma generate (colonnes ajoutées).
-- =====================================================================

ALTER TABLE suppliers       ADD COLUMN IF NOT EXISTS lead_time_days     SMALLINT NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 180);
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS approved_at        TIMESTAMPTZ;
ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS supplier_reference VARCHAR(60);     -- n° de devis ou de proforma du fournisseur
ALTER TABLE inventories     ADD COLUMN IF NOT EXISTS inventory_no       VARCHAR(20);
ALTER TABLE inventory_lines ADD COLUMN IF NOT EXISTS note               VARCHAR(255);    -- explication d'un écart

-- Numéro des inventaires déjà présents
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id FROM inventories WHERE inventory_no IS NULL ORDER BY started_at LOOP
    UPDATE inventories SET inventory_no = next_document_no('INV') WHERE id = r.id;
  END LOOP;
END $$;
ALTER TABLE inventories ALTER COLUMN inventory_no SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventories_no ON inventories (inventory_no);
-- Un seul inventaire en cours à la fois par établissement
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_in_progress ON inventories (facility_id) WHERE status = 'in_progress';
CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders (status, created_at);
CREATE INDEX IF NOT EXISTS idx_movements_ref ON stock_movements (reference_type, reference_id);

-- Délais habituels des fournisseurs de la démo
UPDATE suppliers SET lead_time_days = 3 WHERE code = 'FANASITRANA' AND lead_time_days = 7;
UPDATE suppliers SET lead_time_days = 10 WHERE code = 'MEDIKA' AND lead_time_days = 7;

-- Valider les achats (au-dessus du seuil) et les gros écarts d'inventaire
INSERT INTO permissions (code, module, description)
VALUES ('procurement:approve', 'pharmacy', 'Valider les commandes fournisseurs et les écarts d''inventaire importants')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'procurement:approve'
 WHERE r.code IN ('FINANCE', 'DIRECTOR')
ON CONFLICT DO NOTHING;

INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, v.key, v.value::jsonb, v.description
  FROM (VALUES
    ('procurement.approval_threshold', '1000000', 'Commande fournisseur : montant (Ar) à partir duquel la validation du responsable financier est obligatoire'),
    ('procurement.coverage_days', '60', 'Proposition de commande : nombre de jours de consommation à couvrir'),
    ('inventory.approval_threshold', '200000', 'Inventaire : valeur totale des écarts (Ar) au-delà de laquelle la validation du responsable financier est obligatoire')
  ) AS v(key, value, description)
 WHERE NOT EXISTS (SELECT 1 FROM settings s WHERE s.facility_id IS NULL AND s.key = v.key);

INSERT INTO notification_templates (code, channel, language, subject, body) VALUES
  ('PURCHASE_ORDER', 'email', 'fr', 'Bon de commande {{order.no}} — Centre Médical Mahavelogno',
   E'Bonjour,\n\nVeuillez trouver ci-joint notre bon de commande {{order.no}} ({{order.lines}} article(s), {{order.total}} Ar).\nLivraison souhaitée : {{order.expected}}.\n\nMerci de nous confirmer la commande et le délai de livraison, et de mentionner le numéro {{order.no}} sur le bon de livraison et la facture.\n\nService pharmacie\nCentre Médical Mahavelogno — {{clinic.phone}}')
ON CONFLICT (code, channel, language) DO NOTHING;

DROP TRIGGER IF EXISTS trg_purchase_orders_audit ON purchase_orders;
CREATE TRIGGER trg_purchase_orders_audit AFTER INSERT OR UPDATE OR DELETE ON purchase_orders
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_purchase_order_lines_audit ON purchase_order_lines;
CREATE TRIGGER trg_purchase_order_lines_audit AFTER INSERT OR UPDATE OR DELETE ON purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_inventories_audit ON inventories;
CREATE TRIGGER trg_inventories_audit AFTER INSERT OR UPDATE OR DELETE ON inventories
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_inventory_lines_audit ON inventory_lines;
CREATE TRIGGER trg_inventory_lines_audit AFTER INSERT OR UPDATE OR DELETE ON inventory_lines
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();
DROP TRIGGER IF EXISTS trg_suppliers_audit ON suppliers;
CREATE TRIGGER trg_suppliers_audit AFTER INSERT OR UPDATE OR DELETE ON suppliers
  FOR EACH ROW EXECUTE FUNCTION fn_audit_row_change();

SELECT 'Mise à jour 011 appliquée' AS resultat;

-- =====================================================================
-- Mise à jour 012 : double authentification (TOTP)
--  - secret en cours d'activation, date d'activation, anti-rejeu, compteur d'échecs ;
--  - codes de secours (empreintes seulement, utilisables une fois) ;
--  - réglage : double authentification obligatoire pour les rôles sensibles ;
--  - le journal d'audit n'enregistre jamais les secrets.
--
-- À exécuter UNE FOIS dans pgAdmin (Query Tool, base mahavelogno, F5).
-- Sans effet si elle a déjà été appliquée.
-- Ensuite : npx prisma generate (colonnes et table ajoutées).
-- =====================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_pending_secret_enc BYTEA;            -- secret généré, pas encore confirmé
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled_at         TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_step          BIGINT;           -- dernier code accepté : un code ne sert qu'une fois
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_failed_count       SMALLINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_recovery_codes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   CHAR(64)    NOT NULL,            -- SHA-256 du code ; le code lui-même n'est jamais stocké
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at     TIMESTAMPTZ,
  UNIQUE (user_id, code_hash)
);
CREATE INDEX IF NOT EXISTS idx_recovery_codes_user ON user_recovery_codes (user_id) WHERE used_at IS NULL;

-- Rôles pour lesquels la double authentification est obligatoire (colonne roles.requires_mfa) :
-- elle n'est imposée que si ce réglage vaut true (à activer avant la mise en service).
INSERT INTO settings (facility_id, key, value, description)
SELECT NULL, 'security.mfa_enforced', 'false'::jsonb,
       'Double authentification obligatoire pour les rôles marqués « requires_mfa » (direction, finance, administrateur, médecins, biologistes)'
 WHERE NOT EXISTS (SELECT 1 FROM settings WHERE facility_id IS NULL AND key = 'security.mfa_enforced');

-- Le journal d'audit n'enregistre aucun secret
CREATE OR REPLACE FUNCTION fn_audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_row     JSONB;
  v_patient UUID;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_patient := CASE
                 WHEN TG_TABLE_NAME = 'patients' THEN (v_row->>'id')::uuid
                 ELSE NULLIF(v_row->>'patient_id', '')::uuid
               END;

  INSERT INTO audit_logs (user_id, action, entity, entity_id, patient_id, ip, request_id, old_values, new_values)
  VALUES (
    fn_app_user_id(),
    CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'UPDATE' THEN 'update' ELSE 'delete' END::audit_action,
    TG_TABLE_NAME,
    v_row->>'id',
    v_patient,
    NULLIF(current_setting('app.ip', true), '')::inet,
    NULLIF(current_setting('app.request_id', true), ''),
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) - 'password_hash' - 'mfa_secret_enc' - 'mfa_pending_secret_enc' - 'code_hash' END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) - 'password_hash' - 'mfa_secret_enc' - 'mfa_pending_secret_enc' - 'code_hash' END
  );
  RETURN NULL;
END $$;

SELECT 'Mise à jour 012 appliquée' AS resultat;


-- =====================================================================
-- PARTIE 2 — DONNÉES DE DÉMONSTRATION
-- =====================================================================
-- =====================================================================
-- CENTRE MÉDICAL MAHAVELOGNO — Jeu de données de démonstration réaliste
--
-- 3 mois d'activité d'une clinique : patients, rendez-vous, consultations,
-- ordonnances, laboratoire, imagerie, pharmacie, caisse, hospitalisation.
-- Les personnes et organismes sont inventés. Les dates sont calculées par
-- rapport au jour d'exécution : la journée en cours est toujours « aujourd'hui ».
--
-- Utilisation dans pgAdmin :
--   1. Sélectionnez la base « mahavelogno » (schéma installé, base vide)
--   2. Tools > Query Tool, ouvrez ce fichier, appuyez sur F5 (≈ 10 à 30 s)
--   3. Un tableau récapitulatif s'affiche à la fin
--
-- Les comptes du personnel doivent être activés (mot de passe à définir
-- par l'application) avant toute connexion.
-- =====================================================================

-- (transaction unique : voir le début du fichier)

-- Sécurité : refuse de s'exécuter deux fois
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM facilities WHERE code = 'MAH') THEN
    RAISE EXCEPTION 'Les données sont déjà présentes (site MAH). Rien n''a été modifié.';
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- Fonctions d'aide (temporaires, disparaissent à la déconnexion)
-- ---------------------------------------------------------------------
-- Date/heure à Antananarivo : pg_temp.at(décalage en jours, '09:00')
CREATE FUNCTION pg_temp.at(p_days INT, p_time TIME) RETURNS TIMESTAMPTZ LANGUAGE sql AS $$
  SELECT (((now() AT TIME ZONE 'Indian/Antananarivo')::date + p_days) + p_time) AT TIME ZONE 'Indian/Antananarivo'
$$;
CREATE FUNCTION pg_temp.fac() RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM facilities WHERE code = 'MAH' $$;
CREATE FUNCTION pg_temp.usr(p_email TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM users WHERE email = p_email $$;
CREATE FUNCTION pg_temp.stf(p_last TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM staff WHERE last_name = p_last $$;
CREATE FUNCTION pg_temp.pat(p_last TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM patients WHERE last_name = p_last $$;
CREATE FUNCTION pg_temp.drg(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM drugs WHERE code = p_code $$;
CREATE FUNCTION pg_temp.act(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM medical_acts WHERE code = p_code $$;
CREATE FUNCTION pg_temp.dept(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM departments WHERE code = p_code $$;
CREATE FUNCTION pg_temp.spe(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM specialties WHERE code = p_code $$;
CREATE FUNCTION pg_temp.lab(p_code TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT id FROM lab_tests WHERE code = p_code $$;

-- Ligne de facture (total de ligne calculé)
CREATE FUNCTION pg_temp.add_line(p_inv UUID, p_type billable_type, p_desc TEXT, p_qty NUMERIC, p_price NUMERIC,
                                 p_catalog UUID DEFAULT NULL, p_src_type TEXT DEFAULT NULL, p_src UUID DEFAULT NULL)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO invoice_lines (invoice_id, item_type, catalog_id, source_type, source_id, description, quantity, unit_price, line_total)
  VALUES (p_inv, p_type, p_catalog, p_src_type, p_src, p_desc, p_qty, p_price, round(p_qty * p_price, 2))
$$;

-- Émission de facture : totaux calculés, part assurance éventuelle
CREATE FUNCTION pg_temp.issue_invoice(p_inv UUID, p_coverage_pct NUMERIC, p_when TIMESTAMPTZ) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_total NUMERIC(14,2); v_ins NUMERIC(14,2);
BEGIN
  SELECT COALESCE(sum(line_total), 0) INTO v_total FROM invoice_lines WHERE invoice_id = p_inv;
  v_ins := round(v_total * p_coverage_pct / 100, 2);
  UPDATE invoice_lines SET coverage_pct = p_coverage_pct WHERE invoice_id = p_inv AND p_coverage_pct > 0;
  UPDATE invoices SET subtotal = v_total, total = v_total, insurer_share = v_ins, patient_share = v_total - v_ins,
                      status = CASE WHEN v_total - v_ins = 0 THEN 'paid' ELSE 'issued' END::invoice_status,
                      issued_at = p_when, due_date = (p_when + INTERVAL '30 days')::date
   WHERE id = p_inv;
END $$;

-- Session de caisse du jour (créée à la demande, clôturée et validée le soir)
CREATE FUNCTION pg_temp.session_for(p_when TIMESTAMPTZ) RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE
  v_id  UUID;
  v_day DATE := (p_when AT TIME ZONE 'Indian/Antananarivo')::date;
BEGIN
  SELECT id INTO v_id FROM cash_sessions
   WHERE cashier_id = pg_temp.usr('caisse@mahavelogno.mg')
     AND (opened_at AT TIME ZONE 'Indian/Antananarivo')::date = v_day;
  IF v_id IS NULL THEN
    INSERT INTO cash_sessions (facility_id, cashier_id, status, opened_at, opening_float, closed_at, expected_cash, declared_cash, validated_by, validated_at)
    VALUES (pg_temp.fac(), pg_temp.usr('caisse@mahavelogno.mg'), 'validated',
            (v_day + TIME '07:45') AT TIME ZONE 'Indian/Antananarivo', 50000,
            (v_day + TIME '17:30') AT TIME ZONE 'Indian/Antananarivo', 50000, 50000,
            pg_temp.usr('finance@mahavelogno.mg'), (v_day + TIME '18:00') AT TIME ZONE 'Indian/Antananarivo')
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END $$;

-- Encaissement réussi
CREATE FUNCTION pg_temp.pay(p_inv UUID, p_method payment_method, p_amount NUMERIC, p_when TIMESTAMPTZ,
                            p_phone TEXT DEFAULT NULL, p_ref TEXT DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO payments (receipt_no, invoice_id, cash_session_id, method, amount, status, payer_phone, provider_ref,
                        idempotency_key, received_by, initiated_at, paid_at)
  SELECT next_document_no('REC'), p_inv, pg_temp.session_for(p_when),
         p_method, p_amount, 'succeeded', p_phone, p_ref, gen_random_uuid()::text,
         pg_temp.usr('caisse@mahavelogno.mg'), p_when, p_when
$$;

-- Délivrance d'un médicament : lot FEFO + mouvement de stock
CREATE FUNCTION pg_temp.dispense(p_disp UUID, p_drug TEXT, p_qty INT, p_presc_line UUID DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_batch UUID; v_price NUMERIC; v_line UUID := gen_random_uuid();
BEGIN
  SELECT b.id INTO v_batch FROM stock_batches b
   WHERE b.drug_id = pg_temp.drg(p_drug) AND b.qty_on_hand - b.qty_reserved >= p_qty
     AND b.expiry_date > CURRENT_DATE AND NOT b.is_quarantined
   ORDER BY b.expiry_date LIMIT 1;
  SELECT unit_price INTO v_price FROM drugs WHERE code = p_drug;
  INSERT INTO dispensation_lines (id, dispensation_id, prescription_line_id, drug_id, batch_id, quantity, unit_price)
  VALUES (v_line, p_disp, p_presc_line, pg_temp.drg(p_drug), v_batch, p_qty, v_price);
  INSERT INTO stock_movements (batch_id, movement_type, quantity, reference_type, reference_id, reason, performed_by)
  VALUES (v_batch, 'dispensation', -p_qty, 'dispensation_line', v_line, 'Délivrance patient', pg_temp.usr('pharmacie@mahavelogno.mg'));
  IF p_presc_line IS NOT NULL THEN
    UPDATE prescription_lines SET quantity_dispensed = quantity_dispensed + p_qty WHERE id = p_presc_line;
  END IF;
END $$;

-- Paramètres vitaux avec IMC calculé
CREATE FUNCTION pg_temp.vitals(p_pat UUID, p_consult UUID, p_when TIMESTAMPTZ, p_sys INT, p_dia INT, p_hr INT,
                               p_temp NUMERIC, p_spo2 INT, p_w NUMERIC, p_h NUMERIC, p_stay UUID DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO vitals (patient_id, consultation_id, stay_id, measured_at, measured_by, systolic_bp, diastolic_bp, heart_rate,
                      temperature_c, spo2, weight_kg, height_cm, bmi)
  VALUES (p_pat, p_consult, p_stay, p_when, pg_temp.stf('RAZAFINDRABE'), p_sys, p_dia, p_hr, p_temp, p_spo2, p_w, p_h,
          round(p_w / ((p_h / 100.0) ^ 2), 2))
$$;

-- =====================================================================
-- 1. Établissement, services, spécialités
-- =====================================================================
INSERT INTO facilities (code, name, address, city, phone, email)
VALUES ('MAH', 'Centre Médical Mahavelogno', 'Lot II A 45, Ambanidia', 'Antananarivo', '+261 20 22 000 00', 'contact@mahavelogno.mg');

INSERT INTO departments (facility_id, code, name, is_clinical) VALUES
  (pg_temp.fac(), 'MG',   'Médecine générale',        true),
  (pg_temp.fac(), 'PED',  'Pédiatrie',                true),
  (pg_temp.fac(), 'GYN',  'Gynécologie-obstétrique',  true),
  (pg_temp.fac(), 'HOSP', 'Hospitalisation médecine', true),
  (pg_temp.fac(), 'LAB',  'Laboratoire',              true),
  (pg_temp.fac(), 'IMG',  'Imagerie médicale',        true),
  (pg_temp.fac(), 'PHA',  'Pharmacie',                false),
  (pg_temp.fac(), 'ADM',  'Administration',           false);

INSERT INTO specialties (code, name) VALUES
  ('MG', 'Médecine générale'), ('PED', 'Pédiatrie'), ('GYN', 'Gynécologie-obstétrique'), ('CARD', 'Cardiologie');

-- =====================================================================
-- 2. Comptes utilisateurs et personnel Clinique2026Demo
-- =====================================================================
INSERT INTO users (email, phone, password_hash, must_change_password, mfa_enabled, mfa_secret_enc) VALUES
  ('admin@mahavelogno.mg',      '+261340100001', 'ACTIVATION-REQUISE', true, false, NULL),
  ('direction@mahavelogno.mg',  '+261340100002', 'ACTIVATION-REQUISE', true, false, NULL),
  ('dr.rakotomalala@mahavelogno.mg', '+261340100010', 'ACTIVATION-REQUISE', true, false, NULL),
  ('dr.randrianarisoa@mahavelogno.mg', '+261340100011', 'ACTIVATION-REQUISE', true, false, NULL),
  ('dr.rasolofo@mahavelogno.mg', '+261340100012', 'ACTIVATION-REQUISE', true, false, NULL),
  ('dr.andrianjafy@mahavelogno.mg', '+261340100013', 'ACTIVATION-REQUISE', true, false, NULL),
  ('infirmiere@mahavelogno.mg', '+261340100020', 'ACTIVATION-REQUISE', true, false, NULL),
  ('pharmacie@mahavelogno.mg',  '+261340100030', 'ACTIVATION-REQUISE', true, false, NULL),
  ('labo@mahavelogno.mg',       '+261340100040', 'ACTIVATION-REQUISE', true, false, NULL),
  ('biologiste@mahavelogno.mg', '+261340100041', 'ACTIVATION-REQUISE', true, false, NULL),
  ('caisse@mahavelogno.mg',     '+261340100050', 'ACTIVATION-REQUISE', true, false, NULL),
  ('finance@mahavelogno.mg',    '+261340100051', 'ACTIVATION-REQUISE', true, false, NULL),
  ('accueil@mahavelogno.mg',    '+261340100060', 'ACTIVATION-REQUISE', true, false, NULL),
  ('radiologie@mahavelogno.mg', '+261340100070', 'ACTIVATION-REQUISE', true, false, NULL);

-- Toutes les actions suivantes sont attribuées à l'administrateur dans l'audit
SELECT set_config('app.user_id', (SELECT id::text FROM users WHERE email = 'admin@mahavelogno.mg'), true),
       set_config('app.ip', '192.168.1.10', true);

INSERT INTO user_roles (user_id, role_id)
SELECT u.id, r.id FROM (VALUES
  ('admin@mahavelogno.mg', 'SYSADMIN'), ('direction@mahavelogno.mg', 'DIRECTOR'),
  ('dr.rakotomalala@mahavelogno.mg', 'DOCTOR'), ('dr.randrianarisoa@mahavelogno.mg', 'DOCTOR'),
  ('dr.rasolofo@mahavelogno.mg', 'DOCTOR'), ('dr.andrianjafy@mahavelogno.mg', 'DOCTOR'),
  ('infirmiere@mahavelogno.mg', 'NURSE'), ('pharmacie@mahavelogno.mg', 'PHARMACIST'),
  ('labo@mahavelogno.mg', 'LAB_TECHNICIAN'), ('biologiste@mahavelogno.mg', 'BIOLOGIST'),
  ('caisse@mahavelogno.mg', 'CASHIER'), ('finance@mahavelogno.mg', 'FINANCE'),
  ('accueil@mahavelogno.mg', 'RECEPTIONIST'), ('radiologie@mahavelogno.mg', 'RADIOLOGIST')
) AS m(email, role) JOIN users u ON u.email = m.email JOIN roles r ON r.code = m.role;

INSERT INTO staff (user_id, facility_id, department_id, staff_type, title, last_name, first_name, specialty_id, license_no, phone)
SELECT pg_temp.usr(m.email), pg_temp.fac(), pg_temp.dept(m.dept), m.st::staff_type, m.title, m.ln, m.fn,
       pg_temp.spe(m.spe), m.lic, m.phone
FROM (VALUES
  ('dr.rakotomalala@mahavelogno.mg',   'MG',   'doctor',         'Dr', 'RAKOTOMALALA',    'Hery',      'MG',   'ONM-1021', '+261340100010'),
  ('dr.randrianarisoa@mahavelogno.mg', 'PED',  'doctor',         'Dr', 'RANDRIANARISOA',  'Fara',      'PED',  'ONM-1187', '+261340100011'),
  ('dr.rasolofo@mahavelogno.mg',       'GYN',  'doctor',         'Dr', 'RASOLOFO',        'Tiana',     'GYN',  'ONM-1342', '+261340100012'),
  ('dr.andrianjafy@mahavelogno.mg',    'MG',   'doctor',         'Dr', 'ANDRIANJAFY',     'Mamy',      'CARD', 'ONM-0988', '+261340100013'),
  ('infirmiere@mahavelogno.mg',        'HOSP', 'nurse',          NULL, 'RAZAFINDRABE',    'Voahangy',  NULL,   NULL,            '+261340100020'),
  ('pharmacie@mahavelogno.mg',         'PHA',  'pharmacist',     'Dr', 'RAVELOJAONA',     'Toky',      NULL,   'ONP-0412', '+261340100030'),
  ('labo@mahavelogno.mg',              'LAB',  'lab_technician', NULL, 'RAKOTONIRINA',    'Fanja',     NULL,   NULL,            '+261340100040'),
  ('biologiste@mahavelogno.mg',        'LAB',  'biologist',      'Dr', 'RAMANANTSOA',     'Haja',      NULL,   'ONP-0533', '+261340100041'),
  ('caisse@mahavelogno.mg',            'ADM',  'cashier',        NULL, 'RAHARIMALALA',    'Nirina',    NULL,   NULL,            '+261340100050'),
  ('finance@mahavelogno.mg',           'ADM',  'finance',        NULL, 'RAKOTOARISOA',    'Andry',     NULL,   NULL,            '+261340100051'),
  ('accueil@mahavelogno.mg',           'ADM',  'receptionist',   NULL, 'RABEARIVELO',     'Lalaina',   NULL,   NULL,            '+261340100060'),
  ('direction@mahavelogno.mg',         'ADM',  'director',       'Dr', 'RAKOTOVAO',       'Fenitra', NULL,   NULL,            '+261340100002'),
  ('radiologie@mahavelogno.mg',        'IMG',  'radiologist',    'Dr', 'RAHARISON',       'Nivo',    NULL,   'ONM-1455',      '+261340100070')
) AS m(email, dept, st, title, ln, fn, spe, lic, phone);

-- Disponibilités : médecins du lundi au vendredi, 08:00-12:00 et 14:00-17:00
INSERT INTO staff_schedules (staff_id, facility_id, weekday, start_time, end_time, slot_minutes, max_overbook)
SELECT s.id, pg_temp.fac(), d, t.s, t.e, CASE WHEN s.last_name = 'RANDRIANARISOA' THEN 15 ELSE 20 END, 2
FROM staff s CROSS JOIN generate_series(1, 5) d
CROSS JOIN (VALUES (TIME '08:00', TIME '12:00'), (TIME '14:00', TIME '17:00')) AS t(s, e)
WHERE s.staff_type = 'doctor';

INSERT INTO staff_absences (staff_id, starts_at, ends_at, reason, created_by)
VALUES (pg_temp.stf('RASOLOFO'), pg_temp.at(10, '00:00'), pg_temp.at(15, '00:00'), 'Congrès de gynécologie', pg_temp.usr('admin@mahavelogno.mg'));

-- =====================================================================
-- 3. Référentiels : CIM-10 (extrait), assurances, catalogues, tarifs
-- =====================================================================
INSERT INTO icd10_codes (code, label, chapter, category) VALUES
  ('I10',   'Hypertension essentielle (primitive)',                          'IX',   'I10'),
  ('E11.9', 'Diabète sucré de type 2, sans complication',                    'IV',   'E11'),
  ('B54',   'Paludisme, sans précision',                                     'I',    'B54'),
  ('B50.9', 'Paludisme à Plasmodium falciparum, sans précision',             'I',    'B50'),
  ('J06.9', 'Infection aiguë des voies respiratoires supérieures, sans précision', 'X', 'J06'),
  ('J18.9', 'Pneumopathie, sans précision',                                  'X',    'J18'),
  ('A09',   'Gastro-entérite et colite d''origine infectieuse, sans précision', 'I',  'A09'),
  ('K29.7', 'Gastrite, sans précision',                                      'XI',   'K29'),
  ('N39.0', 'Infection des voies urinaires, siège non précisé',              'XIV',  'N39'),
  ('D50.9', 'Anémie par carence en fer, sans précision',                     'III',  'D50'),
  ('Z34.9', 'Surveillance d''une grossesse normale, sans précision',         'XXI',  'Z34'),
  ('Z00.0', 'Examen médical général',                                        'XXI',  'Z00');

INSERT INTO insurers (code, name, insurer_type, default_coverage_pct, phone) VALUES
  ('AVOTRA',  'Mutuelle Santé Avotra',      'mutual',    70, '+261 20 22 111 11'),
  ('FANANTENANA', 'Fanantenana Assurances',  'insurance', 80, '+261 20 22 222 22'),
  ('ENTR-SOA', 'Soa Trading SARL',    'employer', 100, '+261 20 22 333 33');

INSERT INTO medical_acts (code, name, category, specialty_id, price) VALUES
  ('CONS-MG',   'Consultation médecine générale',     'consultation', pg_temp.spe('MG'),   20000),
  ('CONS-PED',  'Consultation pédiatrique',           'consultation', pg_temp.spe('PED'),  25000),
  ('CONS-GYN',  'Consultation gynécologique',         'consultation', pg_temp.spe('GYN'),  30000),
  ('CONS-CARD', 'Consultation cardiologique',         'consultation', pg_temp.spe('CARD'), 35000),
  ('CONS-URG',  'Consultation en urgence',            'consultation', NULL,                30000),
  ('INJ',       'Injection IM/IV',                    'nursing',      NULL,                 3000),
  ('PANS',      'Pansement simple',                   'nursing',      NULL,                 5000),
  ('PERF',      'Pose de perfusion',                  'nursing',      NULL,                10000),
  ('CERT',      'Certificat médical',                 'certificate',  NULL,                10000),
  ('CH-STD',    'Journée d''hospitalisation, chambre commune', 'room_day', NULL,           40000),
  ('CH-PRIV',   'Journée d''hospitalisation, chambre individuelle', 'room_day', NULL,      80000);

INSERT INTO drugs (code, name, dci, form, strength, dispensing_unit, default_route, therapeutic_class, unit_price, reorder_level, is_critical, requires_prescription) VALUES
  ('PARA500',  'Paracétamol 500 mg',                'paracétamol',             'comprimé',   '500 mg',        'comprimé', 'oral', 'Antalgique / antipyrétique',  100,  500, true,  false),
  ('AMOX500',  'Amoxicilline 500 mg',               'amoxicilline',            'gélule',     '500 mg',        'gélule',   'oral', 'Antibiotique (pénicilline)',  300,  300, true,  true),
  ('ALU20',    'Artéméther/Luméfantrine 20/120 mg', 'artéméther/luméfantrine', 'comprimé',   '20 mg/120 mg',  'comprimé', 'oral', 'Antipaludique',               600,  240, true,  true),
  ('AMLO5',    'Amlodipine 5 mg',                   'amlodipine',              'comprimé',   '5 mg',          'comprimé', 'oral', 'Antihypertenseur',            250,  200, false, true),
  ('METF500',  'Metformine 500 mg',                 'metformine',              'comprimé',   '500 mg',        'comprimé', 'oral', 'Antidiabétique oral',         150,  300, false, true),
  ('OMEP20',   'Oméprazole 20 mg',                  'oméprazole',              'gélule',     '20 mg',         'gélule',   'oral', 'Inhibiteur de la pompe à protons', 200, 150, false, true),
  ('IBU400',   'Ibuprofène 400 mg',                 'ibuprofène',              'comprimé',   '400 mg',        'comprimé', 'oral', 'Anti-inflammatoire non stéroïdien', 150, 200, false, false),
  ('SRO',      'Sels de réhydratation orale',       'sels de réhydratation orale', 'sachet', '20,5 g',        'sachet',   'oral', 'Réhydratation',               500,  100, true,  false),
  ('FERFOL',   'Fer + acide folique',               'fer/acide folique',       'comprimé',   '60 mg/0,4 mg',  'comprimé', 'oral', 'Antianémique',                100,  300, false, false),
  ('CEFT1G',   'Ceftriaxone 1 g injectable',        'ceftriaxone',             'poudre injectable', '1 g',    'flacon',   'iv',   'Antibiotique (céphalosporine)', 4500, 50, true, true),
  ('GLU5',     'Sérum glucosé 5 % 500 mL',          'glucose',                 'soluté',     '5 %',           'poche',    'iv',   'Soluté de perfusion',        3500,   60, true,  true),
  ('COTRI480', 'Cotrimoxazole 400/80 mg',           'sulfaméthoxazole/triméthoprime', 'comprimé', '400 mg/80 mg', 'comprimé', 'oral', 'Antibiotique (sulfamide)', 120, 200, false, true);

INSERT INTO drug_interactions (dci_a, dci_b, severity, description, recommendation) VALUES
  ('amlodipine', 'ibuprofène', 'moderate',
   'Les anti-inflammatoires non stéroïdiens peuvent diminuer l''effet antihypertenseur.',
   'Préférer le paracétamol ; sinon surveiller la tension.'),
  ('fer/acide folique', 'oméprazole', 'minor',
   'Les inhibiteurs de la pompe à protons peuvent réduire l''absorption du fer.',
   'Surveiller l''efficacité du traitement martial.');

-- Analyses : NFS (bilan avec composants), glycémie, créatinine, TDR paludisme
INSERT INTO lab_tests (code, name, category, specimen_type, result_kind, unit, price, turnaround_hours, display_order) VALUES
  ('NFS',   'Numération formule sanguine',    'Hématologie',   'blood', 'numeric', NULL,    15000, 4, 1),
  ('GLY',   'Glycémie à jeun',                'Biochimie',     'serum', 'numeric', 'g/L',    5000, 2, 2),
  ('CREAT', 'Créatininémie',                  'Biochimie',     'serum', 'numeric', 'mg/L',   8000, 4, 3),
  ('TDR',   'Test de diagnostic rapide du paludisme', 'Parasitologie', 'blood', 'choice', NULL, 6000, 1, 4);
UPDATE lab_tests SET allowed_values = ARRAY['Positif', 'Négatif'] WHERE code = 'TDR';
INSERT INTO lab_tests (code, name, parent_test_id, category, specimen_type, result_kind, unit, price, display_order) VALUES
  ('NFS-HB',  'Hémoglobine', pg_temp.lab('NFS'), 'Hématologie', 'blood', 'numeric', 'g/dL', 0, 1),
  ('NFS-GB',  'Leucocytes',  pg_temp.lab('NFS'), 'Hématologie', 'blood', 'numeric', 'G/L',  0, 2),
  ('NFS-PLQ', 'Plaquettes',  pg_temp.lab('NFS'), 'Hématologie', 'blood', 'numeric', 'G/L',  0, 3);

INSERT INTO lab_reference_ranges (test_id, sex, age_min_days, low, high, critical_low, critical_high, reference_text) VALUES
  (pg_temp.lab('NFS-HB'),  'M', 6570, 13,   17,   7,   20,   NULL),
  (pg_temp.lab('NFS-HB'),  'F', 6570, 12,   16,   7,   20,   NULL),
  (pg_temp.lab('NFS-GB'),  NULL, 6570, 4,   10,   2,   30,   NULL),
  (pg_temp.lab('NFS-PLQ'), NULL, 6570, 150, 400,  50,  1000, NULL),
  (pg_temp.lab('GLY'),     NULL, 6570, 0.70, 1.10, 0.40, 4.00, NULL),
  (pg_temp.lab('CREAT'),   'M', 6570, 7,    13,   NULL, 40,  NULL),
  (pg_temp.lab('CREAT'),   'F', 6570, 5,    11,   NULL, 40,  NULL),
  (pg_temp.lab('TDR'),     NULL, 0,   NULL, NULL, NULL, NULL, 'Négatif');

INSERT INTO imaging_exams (code, name, modality, body_part, price, duration_minutes, preparation) VALUES
  ('RX-THX',   'Radiographie du thorax (face)', 'xray',       'Thorax',  25000, 15, NULL),
  ('ECHO-ABD', 'Échographie abdominale',        'ultrasound', 'Abdomen', 40000, 30, 'Être à jeun depuis 6 heures'),
  ('ECHO-OBS', 'Échographie obstétricale',      'ultrasound', 'Pelvis',  45000, 30, 'Vessie pleine'),
  ('ECG',      'Électrocardiogramme',           'ecg',        'Cœur',    20000, 15, NULL);

-- =====================================================================
-- 4. Pharmacie : fournisseurs, commande reçue, lots en stock
-- =====================================================================
INSERT INTO suppliers (code, name, contact, phone, email, address) VALUES
  ('FANASITRANA', 'Fanasitrana Distribution', 'Service commercial', '+261 20 22 444 44', 'commandes@fanasitrana.example.com', 'Antananarivo'),
  ('MEDIKA',      'Medika Import',         'M. Rakoto',          '+261 20 22 555 55', 'ventes@medika-import.example.com', 'Toamasina');

INSERT INTO purchase_orders (order_no, facility_id, supplier_id, status, ordered_at, expected_at, created_by, approved_by)
VALUES (next_document_no('CMD', pg_temp.fac()), pg_temp.fac(), (SELECT id FROM suppliers WHERE code = 'FANASITRANA'),
        'received', pg_temp.at(-105, '10:00'), CURRENT_DATE - 100,
        pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.usr('finance@mahavelogno.mg'));

-- Lots : (médicament, n° de lot, péremption en jours, quantité reçue, coût unitaire, fournisseur)
WITH lots(code, batch_no, expiry_days, qty, cost, supplier) AS (VALUES
  ('PARA500',  'PAR-2025-118', 540, 3000,  60, 'FANASITRANA'),
  ('AMOX500',  'AMX-2025-077', 420, 1000, 180, 'FANASITRANA'),
  ('ALU20',    'ALU-2025-031', 300,  840, 380, 'MEDIKA'),
  ('AMLO5',    'AML-2025-012', 600,  600, 150, 'FANASITRANA'),
  ('METF500',  'MET-2025-044', 500,  900,  90, 'FANASITRANA'),
  ('OMEP20',   'OME-2025-009', 400,  400, 120, 'FANASITRANA'),
  ('IBU400',   'IBU-2025-061', 480,  500,  90, 'FANASITRANA'),
  ('SRO',      'SRO-2025-005', 700,  300, 300, 'MEDIKA'),
  ('FERFOL',   'FER-2025-020', 360, 1000,  60, 'FANASITRANA'),
  ('CEFT1G',   'CEF-2025-003', 450,   40, 2900, 'MEDIKA'),       -- sous le seuil (50)
  ('GLU5',     'GLU-2025-017', 600,  150, 2200, 'MEDIKA'),
  ('COTRI480', 'COT-2025-028', 380,  400,  70, 'FANASITRANA')
), po_lines AS (
  INSERT INTO purchase_order_lines (purchase_order_id, drug_id, qty_ordered, qty_received, unit_cost)
  SELECT (SELECT id FROM purchase_orders LIMIT 1), pg_temp.drg(code), sum(qty), sum(qty), max(cost)
    FROM lots GROUP BY code
  RETURNING id, drug_id
), batches AS (
  INSERT INTO stock_batches (facility_id, drug_id, batch_no, expiry_date, unit_cost, supplier_id, po_line_id, received_at)
  SELECT pg_temp.fac(), pg_temp.drg(l.code), l.batch_no, CURRENT_DATE + l.expiry_days, l.cost,
         (SELECT id FROM suppliers WHERE code = l.supplier),
         (SELECT p.id FROM po_lines p WHERE p.drug_id = pg_temp.drg(l.code)), pg_temp.at(-100, '11:00')
    FROM lots l
  RETURNING id, batch_no
)
INSERT INTO stock_movements (batch_id, movement_type, quantity, reference_type, reason, performed_by, performed_at)
SELECT b.id, 'receipt', l.qty, 'purchase_order_line', 'Réception commande fournisseur',
       pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.at(-100, '11:00')
  FROM batches b JOIN lots l ON l.batch_no = b.batch_no;

UPDATE purchase_orders SET total_amount = (SELECT sum(qty_ordered * unit_cost) FROM purchase_order_lines);

-- Casse constatée sur un lot
INSERT INTO stock_movements (batch_id, movement_type, quantity, reason, performed_by, performed_at)
VALUES ((SELECT id FROM stock_batches WHERE batch_no = 'GLU-2025-017'), 'loss', -2, 'Poches percées à la réception',
        pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.at(-99, '09:00'));

-- =====================================================================
-- 5. Hospitalisation : chambres et lits
-- =====================================================================
INSERT INTO rooms (facility_id, department_id, room_no, room_type, floor, daily_act_id) VALUES
  (pg_temp.fac(), pg_temp.dept('HOSP'), '101', 'double',    '1', pg_temp.act('CH-STD')),
  (pg_temp.fac(), pg_temp.dept('HOSP'), '102', 'double',    '1', pg_temp.act('CH-STD')),
  (pg_temp.fac(), pg_temp.dept('HOSP'), '103', 'private',   '1', pg_temp.act('CH-PRIV')),
  (pg_temp.fac(), pg_temp.dept('PED'),  '201', 'pediatric', '2', pg_temp.act('CH-STD'));
INSERT INTO beds (room_id, label, status)
SELECT r.id, r.room_no || '-' || b, 'available'
  FROM rooms r CROSS JOIN unnest(CASE WHEN r.room_type = 'private' THEN ARRAY['A'] ELSE ARRAY['A', 'B'] END) b;
UPDATE beds SET status = 'maintenance' WHERE label = '102-B';

-- =====================================================================
-- 6. Patients, contacts, assurances, consentements, antécédents
-- =====================================================================
INSERT INTO patients (patient_no, last_name, first_name, dob, dob_is_estimated, sex, national_id, phone, email,
                      address, fokontany, city, region, occupation, marital_status, preferred_language,
                      registered_facility_id, created_by, created_at)
SELECT next_document_no('PAT'), p.ln, p.fn, p.dob::date, p.est, p.sex::sex_code, p.cin, p.phone, p.email,
       p.addr, p.fkt, 'Antananarivo', 'Analamanga', p.job, p.ms::marital_status, p.lang,
       pg_temp.fac(), pg_temp.usr('accueil@mahavelogno.mg'), pg_temp.at(-p.since, '08:30')
FROM (VALUES
  ('RAZAFY',          'Hery Nirina',     '1968-03-14', false, 'M', '101231000001', '+261341234501', NULL, 'Lot IV G 12',  'Ambanidia',      'Commerçant',     'married',  'fr', 60),
  ('RAKOTOBE',        'Lalao',           '1985-11-02', false, 'F', '101232000002', '+261321234502', NULL,                       'Lot II M 8',   'Ankorondrano',   'Enseignante',    'married',  'mg', 45),
  ('ANDRIAMAHEFA',    'Tsiry',           '2019-06-21', false, 'M', NULL,           NULL,            NULL,                       'Lot 67 Ha',    '67 Ha',          NULL,             'single',   'mg', 30),
  ('RANAIVO',         'Mialy',           '1996-01-30', false, 'F', '101232000004', '+261331234504', NULL,     'Lot III A 4',  'Isotry',         'Comptable',      'married',  'fr', 25),
  ('RAMAROSON',       'Jean Claude',     '1955-08-09', false, 'M', '101231000005', '+261341234505', NULL,                       'Lot VB 77',    'Andravoahangy',  'Retraité',       'widowed',  'mg', 20),
  ('RASOANIRINA',     'Holy',            '1990-04-17', false, 'F', '101232000006', '+261341234506', NULL,    'Lot IVL 3',    'Ampefiloha',     'Couturière',     'single',   'mg', 12),
  ('RAKOTONDRABE',    'Fidy',            '2021-02-05', true,  'M', NULL,           NULL,            NULL,                       'Lot II B 19',  'Analakely',      NULL,             'single',   'mg', 6),
  ('RANDRIAMANANTENA','Solofo',          '1979-12-24', false, 'M', '101231000008', '+261321234508', NULL,                       'Lot VI 210',   'Ambohijatovo',   'Chauffeur',      'married',  'fr', 3)
) AS p(ln, fn, dob, est, sex, cin, phone, email, addr, fkt, job, ms, lang, since)
ORDER BY p.since DESC;

-- Contacts (obligatoires pour les enfants : tuteur légal)
INSERT INTO patient_contacts (patient_id, full_name, relationship, phone, is_legal_guardian) VALUES
  (pg_temp.pat('ANDRIAMAHEFA'),  'ANDRIAMAHEFA Rado',  'Père',    '+261341234590', true),
  (pg_temp.pat('ANDRIAMAHEFA'),  'RAKOTOBE Lalao',     'Mère',    '+261321234502', true),
  (pg_temp.pat('RAKOTONDRABE'),  'RAKOTONDRABE Nivo',  'Mère',    '+261331234591', true),
  (pg_temp.pat('RAMAROSON'),     'RAMAROSON Hanta',    'Fille',   '+261341234592', false),
  (pg_temp.pat('RAZAFY'),        'RAZAFY Vola',        'Épouse',  '+261341234593', false);

INSERT INTO patient_insurances (patient_id, insurer_id, policy_no, coverage_pct, valid_from, valid_to) VALUES
  (pg_temp.pat('RAZAFY'),           (SELECT id FROM insurers WHERE code = 'AVOTRA'),      'AV-2024-00881', 70,  CURRENT_DATE - 400, CURRENT_DATE + 330),
  (pg_temp.pat('RANAIVO'),          (SELECT id FROM insurers WHERE code = 'FANANTENANA'), 'FA-77120',      80,  CURRENT_DATE - 200, NULL),
  (pg_temp.pat('RANDRIAMANANTENA'), (SELECT id FROM insurers WHERE code = 'ENTR-SOA'),    'SOA-EMP-045',   100, CURRENT_DATE - 900, NULL);

INSERT INTO patient_consents (patient_id, consent_type, granted, method, collected_by, collected_at)
SELECT p.id, c.t::consent_type, c.g, 'paper', pg_temp.usr('accueil@mahavelogno.mg'), p.created_at
  FROM patients p
 CROSS JOIN (VALUES ('data_processing', true), ('sms_contact', true)) AS c(t, g);
UPDATE patient_consents SET granted = false
 WHERE consent_type = 'sms_contact' AND patient_id = pg_temp.pat('RAMAROSON');

-- Adresses e-mail (domaine réservé example.com : aucun risque d'écrire à une vraie personne)
UPDATE patients SET email = v.mail
  FROM (VALUES ('RAZAFY', 'hery.razafy@example.com'), ('RANAIVO', 'mialy.ranaivo@example.com'),
               ('RANDRIAMANANTENA', 'solofo.randria@example.com'), ('RASOANIRINA', 'holy.rasoanirina@example.com')) v(ln, mail)
 WHERE patients.id = pg_temp.pat(v.ln);
-- Accord pour les e-mails : trois patients sur quatre (Mme RASOANIRINA n'a pas répondu)
INSERT INTO patient_consents (patient_id, consent_type, granted, method, collected_by, collected_at)
SELECT pg_temp.pat(v.ln), 'email_contact', true, 'paper', pg_temp.usr('accueil@mahavelogno.mg'), now() - interval '20 days'
  FROM (VALUES ('RAZAFY'), ('RANAIVO'), ('RANDRIAMANANTENA')) v(ln);

UPDATE medical_records SET blood_group = v.bg::blood_group
  FROM (VALUES ('RAZAFY', 'O+'), ('RAKOTOBE', 'A+'), ('RANAIVO', 'B+'), ('RAMAROSON', 'O-'), ('RANDRIAMANANTENA', 'AB+')) v(ln, bg)
 WHERE medical_records.patient_id = pg_temp.pat(v.ln);

INSERT INTO allergies (patient_id, allergen_type, substance, reaction, severity, recorded_by) VALUES
  (pg_temp.pat('RAKOTOBE'),  'drug', 'amoxicilline', 'Urticaire généralisée', 'moderate', pg_temp.usr('dr.rakotomalala@mahavelogno.mg')),
  (pg_temp.pat('RAMAROSON'), 'drug', 'ibuprofène',   'Douleurs gastriques, saignement digestif', 'severe', pg_temp.usr('dr.andrianjafy@mahavelogno.mg')),
  (pg_temp.pat('RASOANIRINA'), 'food', 'crevettes',  'Œdème des lèvres', 'moderate', pg_temp.usr('dr.rasolofo@mahavelogno.mg'));

INSERT INTO medical_history (patient_id, history_type, icd10_code, label, onset_date, is_chronic, recorded_by) VALUES
  (pg_temp.pat('RAZAFY'),    'medical', 'I10',   'Hypertension artérielle',        '2015-01-01', true,  pg_temp.usr('dr.andrianjafy@mahavelogno.mg')),
  (pg_temp.pat('RAMAROSON'), 'medical', 'I10',   'Hypertension artérielle',        '2008-01-01', true,  pg_temp.usr('dr.andrianjafy@mahavelogno.mg')),
  (pg_temp.pat('RAMAROSON'), 'medical', 'E11.9', 'Diabète de type 2',              '2012-01-01', true,  pg_temp.usr('dr.andrianjafy@mahavelogno.mg')),
  (pg_temp.pat('RAMAROSON'), 'surgical', NULL,   'Appendicectomie',                '1980-01-01', false, pg_temp.usr('dr.andrianjafy@mahavelogno.mg')),
  (pg_temp.pat('RAKOTOBE'),  'family',  'E11.9', 'Diabète de type 2 chez la mère', NULL,         false, pg_temp.usr('dr.rakotomalala@mahavelogno.mg')),
  (pg_temp.pat('RANAIVO'),   'obstetric', NULL,  'G1P0, grossesse en cours',       CURRENT_DATE - 140, false, pg_temp.usr('dr.rasolofo@mahavelogno.mg'));

-- =====================================================================
-- 7. Session de caisse du jour (ouverte) — les jours passés sont créés à la demande
-- =====================================================================
INSERT INTO cash_sessions (facility_id, cashier_id, status, opened_at, opening_float)
VALUES (pg_temp.fac(), pg_temp.usr('caisse@mahavelogno.mg'), 'open', pg_temp.at(0, '07:45'), 50000);

-- =====================================================================
-- 8. Historique : consultations passées (avec ordonnances, examens,
--    délivrances et factures)
-- =====================================================================

-- --- 8.1 RAZAFY : suivi HTA il y a 21 jours (Dr ANDRIANJAFY), payé + part mutuelle
WITH a AS (
  INSERT INTO appointments (facility_id, patient_id, staff_id, specialty_id, slot_start, slot_end, status, channel, reason, created_by)
  VALUES (pg_temp.fac(), pg_temp.pat('RAZAFY'), pg_temp.stf('ANDRIANJAFY'), pg_temp.spe('CARD'),
          pg_temp.at(-21, '09:00'), pg_temp.at(-21, '09:20'), 'completed', 'phone', 'Suivi hypertension', pg_temp.usr('accueil@mahavelogno.mg'))
  RETURNING id
)
INSERT INTO consultations (facility_id, patient_id, staff_id, appointment_id, consultation_type, reason, history_of_illness,
                           clinical_exam, conclusion, follow_up_date, status, started_at, closed_at)
SELECT pg_temp.fac(), pg_temp.pat('RAZAFY'), pg_temp.stf('ANDRIANJAFY'), a.id, 'chronic_follow_up',
       'Suivi HTA, céphalées matinales', 'HTA connue depuis 2015, traitement mal suivi depuis 2 mois.',
       'TA 158/96, auscultation cardiaque normale, pas d''œdème.', 'HTA mal contrôlée. Reprise du traitement, contrôle dans 1 mois.',
       CURRENT_DATE + 9, 'closed', pg_temp.at(-21, '09:05'), pg_temp.at(-21, '09:25')
  FROM a;

-- --- 8.2 RAKOTOBE : paludisme il y a 14 jours (Dr RAKOTOMALALA), TDR positif, payé en MVola
INSERT INTO consultations (facility_id, patient_id, staff_id, consultation_type, reason, history_of_illness, clinical_exam,
                           conclusion, status, started_at, closed_at)
VALUES (pg_temp.fac(), pg_temp.pat('RAKOTOBE'), pg_temp.stf('RAKOTOMALALA'), 'first_visit',
        'Fièvre et frissons depuis 2 jours', 'Retour d''un séjour à Mahajanga il y a 10 jours.', 'T° 39,2 °C, pas de signe de gravité.',
        'Paludisme simple confirmé par TDR. Traitement par artéméther/luméfantrine.', 'closed',
        pg_temp.at(-14, '10:10'), pg_temp.at(-14, '10:40'));

-- --- 8.3 ANDRIAMAHEFA (enfant) : rhinopharyngite il y a 10 jours (Dr RANDRIANARISOA), payé en espèces
INSERT INTO consultations (facility_id, patient_id, staff_id, consultation_type, reason, clinical_exam, conclusion,
                           status, started_at, closed_at)
VALUES (pg_temp.fac(), pg_temp.pat('ANDRIAMAHEFA'), pg_temp.stf('RANDRIANARISOA'), 'first_visit',
        'Toux et nez qui coule depuis 3 jours', 'T° 38,1 °C, tympans normaux, gorge rouge.',
        'Rhinopharyngite virale. Traitement symptomatique.', 'closed', pg_temp.at(-10, '15:00'), pg_temp.at(-10, '15:20'));

-- --- 8.4 RANAIVO : suivi de grossesse il y a 7 jours (Dr RASOLOFO), part assurance 80 %, partiellement payé
INSERT INTO consultations (facility_id, patient_id, staff_id, consultation_type, reason, clinical_exam, conclusion,
                           follow_up_date, status, started_at, closed_at)
VALUES (pg_temp.fac(), pg_temp.pat('RANAIVO'), pg_temp.stf('RASOLOFO'), 'follow_up',
        'Consultation prénatale, 20 semaines d''aménorrhée', 'TA 115/70, hauteur utérine conforme, bruits du cœur fœtal présents.',
        'Grossesse évolutive normale. Supplémentation en fer, échographie morphologique.', CURRENT_DATE + 21,
        'closed', pg_temp.at(-7, '08:30'), pg_temp.at(-7, '09:00'));

-- --- 8.5 RAMAROSON : diabète + HTA il y a 3 jours (Dr ANDRIANJAFY), puis hospitalisé (voir § 10)
INSERT INTO consultations (facility_id, patient_id, staff_id, consultation_type, reason, history_of_illness, clinical_exam,
                           conclusion, status, started_at, closed_at)
VALUES (pg_temp.fac(), pg_temp.pat('RAMAROSON'), pg_temp.stf('ANDRIANJAFY'), 'emergency',
        'Toux productive, fièvre et essoufflement', 'Diabétique et hypertendu connu. Symptômes depuis 4 jours.',
        'T° 39,0 °C, FR 26/min, SpO2 91 %, crépitants base droite.',
        'Pneumopathie chez un patient diabétique : hospitalisation, antibiothérapie IV.', 'closed',
        pg_temp.at(-3, '16:00'), pg_temp.at(-3, '16:45'));

-- Paramètres vitaux des consultations
SELECT pg_temp.vitals(c.patient_id, c.id, c.started_at, v.sys, v.dia, v.hr, v.t, v.spo2, v.w, v.h)
  FROM consultations c JOIN patients p ON p.id = c.patient_id
  JOIN (VALUES ('RAZAFY', 158, 96, 78, 36.8, 98, 84.0, 172.0),
               ('RAKOTOBE', 112, 70, 104, 39.2, 97, 61.0, 160.0),
               ('ANDRIAMAHEFA', NULL, NULL, 118, 38.1, 98, 18.5, 108.0),
               ('RANAIVO', 115, 70, 86, 36.9, 99, 63.5, 158.0),
               ('RAMAROSON', 146, 88, 112, 39.0, 91, 72.0, 168.0)) AS v(ln, sys, dia, hr, t, spo2, w, h)
    ON v.ln = p.last_name;

-- Diagnostics
INSERT INTO consultation_diagnoses (consultation_id, patient_id, icd10_code, is_primary, certainty)
SELECT c.id, c.patient_id, d.code, d.prim, 'confirmed'
  FROM consultations c JOIN patients p ON p.id = c.patient_id
  JOIN (VALUES ('RAZAFY', 'I10', true), ('RAKOTOBE', 'B50.9', true), ('ANDRIAMAHEFA', 'J06.9', true),
               ('RANAIVO', 'Z34.9', true), ('RANAIVO', 'D50.9', false),
               ('RAMAROSON', 'J18.9', true), ('RAMAROSON', 'E11.9', false), ('RAMAROSON', 'I10', false)) AS d(ln, code, prim)
    ON d.ln = p.last_name;

-- Ordonnances (une par consultation) et lignes
INSERT INTO prescriptions (prescription_no, patient_id, prescriber_id, consultation_id, status, issued_at, valid_until)
SELECT next_document_no('ORD'), c.patient_id, c.staff_id, c.id, 'dispensed', c.closed_at, (c.closed_at + INTERVAL '3 months')::date
  FROM consultations c ORDER BY c.started_at;

INSERT INTO prescription_lines (prescription_id, drug_id, dose, route, frequency, times_per_day, duration_days, quantity, instructions, position)
SELECT pr.id, pg_temp.drg(l.code), l.dose, l.route::drug_route, l.freq, l.tpd, l.days, l.qty, l.instr, l.pos
  FROM prescriptions pr JOIN patients p ON p.id = pr.patient_id
  JOIN (VALUES
    ('RAZAFY',       'AMLO5',   '1 comprimé',   'oral', '1 fois par jour, le matin', 1, 30, 30, NULL, 1),
    ('RAKOTOBE',     'ALU20',   '4 comprimés',  'oral', '2 fois par jour',           2, 3,  24, 'Prendre avec un repas ou du lait', 1),
    ('RAKOTOBE',     'PARA500', '2 comprimés',  'oral', '3 fois par jour si fièvre', 3, 3,  18, 'Espacer les prises de 6 heures', 2),
    ('ANDRIAMAHEFA', 'PARA500', '1/2 comprimé', 'oral', '3 fois par jour si fièvre', 3, 3,   5, 'Écraser dans un peu d''eau', 1),
    ('RANAIVO',      'FERFOL',  '1 comprimé',   'oral', '1 fois par jour',           1, 90, 90, 'À distance du thé et du café', 1)
  ) AS l(ln, code, dose, route, freq, tpd, days, qty, instr, pos) ON l.ln = p.last_name
 WHERE NOT (p.last_name = 'RAMAROSON');

-- L'ordonnance de RAMAROSON est remplacée par une prescription hospitalière (§ 10)
UPDATE prescriptions SET status = 'cancelled', cancelled_reason = 'Remplacée par la prescription d''hospitalisation'
 WHERE patient_id = pg_temp.pat('RAMAROSON');

-- Délivrances en pharmacie (le jour de la consultation)
INSERT INTO dispensations (dispensation_no, facility_id, patient_id, prescription_id, pharmacist_id, status, prepared_at, dispensed_at)
SELECT next_document_no('DSP'), pg_temp.fac(), pr.patient_id, pr.id, pg_temp.stf('RAVELOJAONA'), 'dispensed',
       pr.issued_at + INTERVAL '15 minutes', pr.issued_at + INTERVAL '30 minutes'
  FROM prescriptions pr WHERE pr.status = 'dispensed' ORDER BY pr.issued_at;

SELECT pg_temp.dispense(d.id, dr.code, l.quantity::int, l.id)
  FROM dispensations d JOIN prescription_lines l ON l.prescription_id = d.prescription_id
  JOIN drugs dr ON dr.id = l.drug_id ORDER BY d.prepared_at, l.position;

-- Vente libre au comptoir (sans ordonnance)
INSERT INTO dispensations (dispensation_no, facility_id, patient_id, pharmacist_id, status, prepared_at, dispensed_at, notes)
VALUES (next_document_no('DSP'), pg_temp.fac(), NULL, pg_temp.stf('RAVELOJAONA'), 'dispensed', pg_temp.at(-2, '11:00'), pg_temp.at(-2, '11:05'),
        'Vente comptoir');
SELECT pg_temp.dispense((SELECT id FROM dispensations WHERE patient_id IS NULL), 'SRO', 5);
SELECT pg_temp.dispense((SELECT id FROM dispensations WHERE patient_id IS NULL), 'PARA500', 10);

-- Laboratoire : TDR pour RAKOTOBE, NFS + glycémie pour RAMAROSON
INSERT INTO lab_requests (request_no, facility_id, patient_id, requested_by, consultation_id, priority, clinical_info, status, requested_at, completed_at)
SELECT next_document_no('LAB'), pg_temp.fac(), c.patient_id, c.staff_id, c.id, x.prio::order_priority, x.info, 'validated',
       c.started_at + INTERVAL '10 minutes', c.started_at + x.delay
  FROM consultations c JOIN patients p ON p.id = c.patient_id
  JOIN (VALUES ('RAKOTOBE', 'urgent', 'Fièvre au retour de zone d''endémie', INTERVAL '25 minutes'),
               ('RAMAROSON', 'stat', 'Pneumopathie chez un diabétique', INTERVAL '2 hours')) AS x(ln, prio, info, delay)
    ON x.ln = p.last_name;

INSERT INTO lab_request_items (request_id, test_id, status, price)
SELECT r.id, t.id, 'validated', t.price
  FROM lab_requests r JOIN patients p ON p.id = r.patient_id
  JOIN (VALUES ('RAKOTOBE', 'TDR'), ('RAMAROSON', 'NFS'), ('RAMAROSON', 'GLY'), ('RAMAROSON', 'CREAT')) AS x(ln, code)
    ON x.ln = p.last_name
  JOIN lab_tests t ON t.code = x.code;

INSERT INTO lab_samples (request_id, barcode, specimen_type, status, collected_at, collected_by, received_at, received_by)
SELECT r.id, 'ECH' || to_char(r.requested_at, 'YYMMDD') || right(r.request_no, 4), 'blood', 'received',
       r.requested_at + INTERVAL '5 minutes', pg_temp.stf('RAKOTONIRINA'), r.requested_at + INTERVAL '10 minutes', pg_temp.stf('RAKOTONIRINA')
  FROM lab_requests r;

INSERT INTO lab_results (request_item_id, test_id, patient_id, sample_id, value_numeric, value_text, unit, ref_low, ref_high, ref_text,
                         flag, status, entered_by, entered_at, validated_by, validated_at, prescriber_notified_at)
SELECT i.id, t.id, r.patient_id, s.id, x.num, x.txt, t.unit, x.lo, x.hi, x.reftxt, x.flag::result_flag, 'validated',
       pg_temp.stf('RAKOTONIRINA'), r.completed_at - INTERVAL '15 minutes', pg_temp.stf('RAMANANTSOA'), r.completed_at,
       CASE WHEN x.flag LIKE 'critical%' OR x.flag IN ('high', 'low') THEN r.completed_at END
  FROM lab_requests r JOIN patients p ON p.id = r.patient_id
  JOIN lab_samples s ON s.request_id = r.id
  JOIN (VALUES
    ('RAKOTOBE',  'TDR',   'TDR',     NULL,  'Positif', NULL, NULL, 'Négatif', 'abnormal'),
    ('RAMAROSON', 'NFS',   'NFS-HB',  12.1,  NULL,      13,   17,   NULL,      'low'),
    ('RAMAROSON', 'NFS',   'NFS-GB',  16.8,  NULL,      4,    10,   NULL,      'high'),
    ('RAMAROSON', 'NFS',   'NFS-PLQ', 245,   NULL,      150,  400,  NULL,      'normal'),
    ('RAMAROSON', 'GLY',   'GLY',     2.65,  NULL,      0.70, 1.10, NULL,      'high'),
    ('RAMAROSON', 'CREAT', 'CREAT',   11.5,  NULL,      7,    13,   NULL,      'normal')
  ) AS x(ln, item, code, num, txt, lo, hi, reftxt, flag) ON x.ln = p.last_name
  JOIN lab_tests t ON t.code = x.code
  JOIN lab_request_items i ON i.request_id = r.id AND i.test_id = pg_temp.lab(x.item);

-- Imagerie : radio du thorax de RAMAROSON, échographie obstétricale de RANAIVO (prévue)
INSERT INTO imaging_requests (request_no, facility_id, patient_id, requested_by, consultation_id, exam_id, priority, clinical_info,
                              price, status, requested_at, scheduled_at, performed_at, performed_by)
SELECT next_document_no('IMG'), pg_temp.fac(), c.patient_id, c.staff_id, c.id, e.id, x.prio::order_priority, x.info, e.price,
       x.st::imaging_status, c.started_at + INTERVAL '15 minutes', x.sched, x.done, NULL
  FROM consultations c JOIN patients p ON p.id = c.patient_id
  JOIN (VALUES ('RAMAROSON', 'RX-THX', 'stat', 'Suspicion de pneumopathie', 'reported', pg_temp.at(-3, '17:00'), pg_temp.at(-3, '17:10')),
               ('RANAIVO', 'ECHO-OBS', 'routine', 'Échographie morphologique du 2e trimestre', 'scheduled', pg_temp.at(2, '10:00'), NULL::timestamptz)
       ) AS x(ln, exam, prio, info, st, sched, done) ON x.ln = p.last_name
  JOIN imaging_exams e ON e.code = x.exam;

INSERT INTO imaging_reports (request_id, patient_id, technique, findings, conclusion, reported_by, reported_at, is_final, finalized_at)
SELECT r.id, r.patient_id, 'Cliché thoracique de face, debout.',
       'Opacité alvéolaire systématisée du lobe inférieur droit avec bronchogramme aérien. Pas d''épanchement pleural.',
       'Aspect compatible avec une pneumopathie franche lobaire inférieure droite.',
       pg_temp.stf('ANDRIANJAFY'), pg_temp.at(-3, '17:40'), true, pg_temp.at(-3, '17:40')
  FROM imaging_requests r WHERE r.status = 'reported';

-- Certificat médical (arrêt de travail) pour RAKOTOBE
INSERT INTO medical_certificates (certificate_no, patient_id, consultation_id, issued_by, certificate_type, content, rest_days, valid_from, valid_to, issued_at)
SELECT next_document_no('CER'), c.patient_id, c.id, c.staff_id, 'sick_leave',
       'Je soussigné certifie que l''état de santé de la patiente nécessite un arrêt de travail de 3 jours.',
       3, c.closed_at::date, c.closed_at::date + 2, c.closed_at
  FROM consultations c WHERE c.patient_id = pg_temp.pat('RAKOTOBE');

-- =====================================================================
-- 9. Factures des consultations passées et paiements
-- =====================================================================
INSERT INTO invoices (invoice_no, facility_id, patient_id, patient_insurance_id, created_by, created_at)
SELECT next_document_no('FAC'), pg_temp.fac(), c.patient_id,
       (SELECT pi.id FROM patient_insurances pi WHERE pi.patient_id = c.patient_id LIMIT 1),
       pg_temp.usr('caisse@mahavelogno.mg'), c.closed_at + INTERVAL '5 minutes'
  FROM consultations c WHERE c.patient_id <> pg_temp.pat('RAMAROSON')
 ORDER BY c.started_at;

-- Lignes : la consultation…
SELECT pg_temp.add_line(i.id, 'consultation', a.name, 1, a.price, a.id, 'consultation', c.id)
  FROM invoices i JOIN consultations c ON c.patient_id = i.patient_id
  JOIN staff s ON s.id = c.staff_id
  JOIN medical_acts a ON a.code = 'CONS-' || CASE s.last_name WHEN 'ANDRIANJAFY' THEN 'CARD' WHEN 'RANDRIANARISOA' THEN 'PED'
                                                              WHEN 'RASOLOFO' THEN 'GYN' ELSE 'MG' END;
-- … les médicaments délivrés…
SELECT pg_temp.add_line(i.id, 'drug', dr.name, dl.quantity, dl.unit_price, dr.id, 'dispensation_line', dl.id)
  FROM invoices i JOIN dispensations d ON d.patient_id = i.patient_id
  JOIN dispensation_lines dl ON dl.dispensation_id = d.id JOIN drugs dr ON dr.id = dl.drug_id;
-- … les analyses et le certificat
SELECT pg_temp.add_line(i.id, 'lab_test', t.name, 1, it.price, t.id, 'lab_request_item', it.id)
  FROM invoices i JOIN lab_requests r ON r.patient_id = i.patient_id
  JOIN lab_request_items it ON it.request_id = r.id JOIN lab_tests t ON t.id = it.test_id;
SELECT pg_temp.add_line(i.id, 'act', a.name, 1, a.price, a.id, 'medical_certificate', mc.id)
  FROM invoices i JOIN medical_certificates mc ON mc.patient_id = i.patient_id JOIN medical_acts a ON a.code = 'CERT';

-- Émission (part assurance selon le contrat du patient)
SELECT pg_temp.issue_invoice(i.id, COALESCE(pi.coverage_pct, 0), i.created_at)
  FROM invoices i LEFT JOIN patient_insurances pi ON pi.id = i.patient_insurance_id;

-- Paiements
SELECT pg_temp.pay(i.id, 'cash', i.patient_share, i.issued_at + INTERVAL '3 minutes')
  FROM invoices i WHERE i.patient_id = pg_temp.pat('RAZAFY');                              -- espèces (part patient 30 %)
SELECT pg_temp.pay(i.id, 'mvola', i.patient_share, i.issued_at + INTERVAL '4 minutes', '+261341234502', '0451287731')
  FROM invoices i WHERE i.patient_id = pg_temp.pat('RAKOTOBE');                            -- MVola
SELECT pg_temp.pay(i.id, 'cash', 10000, i.issued_at + INTERVAL '2 minutes'),
       pg_temp.pay(i.id, 'orange_money', i.patient_share - 10000, i.issued_at + INTERVAL '5 minutes', '+261321234590', 'CI201211.1543.A77812')
  FROM invoices i WHERE i.patient_id = pg_temp.pat('ANDRIAMAHEFA');                        -- espèces + Orange Money
SELECT pg_temp.pay(i.id, 'airtel_money', 5000, i.issued_at + INTERVAL '3 minutes', '+261331234504', 'MP201214.0912.C33987')
  FROM invoices i WHERE i.patient_id = pg_temp.pat('RANAIVO');                             -- acompte : reste à payer

-- Vente comptoir facturée et payée
WITH inv AS (
  INSERT INTO invoices (invoice_no, facility_id, created_by, created_at)
  VALUES (next_document_no('FAC'), pg_temp.fac(), pg_temp.usr('caisse@mahavelogno.mg'), pg_temp.at(-2, '11:06'))
  RETURNING id
)
SELECT pg_temp.add_line(inv.id, 'drug', dr.name, dl.quantity, dl.unit_price, dr.id, 'dispensation_line', dl.id)
  FROM inv, dispensations d JOIN dispensation_lines dl ON dl.dispensation_id = d.id JOIN drugs dr ON dr.id = dl.drug_id
 WHERE d.patient_id IS NULL;
SELECT pg_temp.issue_invoice(id, 0, pg_temp.at(-2, '11:06')) FROM invoices WHERE patient_id IS NULL;
SELECT pg_temp.pay(id, 'cash', patient_share, pg_temp.at(-2, '11:08')) FROM invoices WHERE patient_id IS NULL;

-- =====================================================================
-- 10. Hospitalisation en cours : RAMAROSON (pneumopathie)
-- =====================================================================
INSERT INTO stays (stay_no, facility_id, patient_id, department_id, origin_consultation_id, requested_by, attending_doctor_id,
                   admission_type, status, reason, requested_at, admitted_at, admitted_by)
SELECT next_document_no('HOS'), pg_temp.fac(), c.patient_id, pg_temp.dept('HOSP'), c.id, c.staff_id, c.staff_id,
       'emergency', 'admitted', 'Pneumopathie lobaire inférieure droite, diabète déséquilibré',
       c.closed_at, c.closed_at + INTERVAL '30 minutes', pg_temp.usr('accueil@mahavelogno.mg')
  FROM consultations c WHERE c.patient_id = pg_temp.pat('RAMAROSON');

-- Lit 101-A, puis transfert en chambre individuelle 103-A le lendemain
INSERT INTO bed_assignments (stay_id, bed_id, start_at, end_at, reason, assigned_by)
SELECT s.id, (SELECT id FROM beds WHERE label = '101-A'), s.admitted_at, pg_temp.at(-2, '10:00'), 'Admission', pg_temp.usr('accueil@mahavelogno.mg')
  FROM stays s;
INSERT INTO bed_assignments (stay_id, bed_id, start_at, reason, assigned_by)
SELECT s.id, (SELECT id FROM beds WHERE label = '103-A'), pg_temp.at(-2, '10:00'), 'Transfert à la demande de la famille (chambre individuelle)',
       pg_temp.usr('infirmiere@mahavelogno.mg')
  FROM stays s;
UPDATE beds SET status = 'available' WHERE label = '101-A';     -- nettoyé depuis

INSERT INTO stay_companions (stay_id, full_name, relationship, phone, is_overnight, start_date)
SELECT id, 'RAMAROSON Hanta', 'Fille', '+261341234592', true, admitted_at::date FROM stays;

-- Paramètres vitaux pendant le séjour (amélioration progressive)
SELECT pg_temp.vitals(s.patient_id, NULL, pg_temp.at(-v.d, v.t), v.sys, v.dia, v.hr, v.temp, v.spo2, 72.0, 168.0, s.id)
  FROM stays s CROSS JOIN (VALUES
    (2, TIME '08:00', 140, 85, 104, 38.6, 93), (2, TIME '20:00', 138, 84, 98, 38.0, 94),
    (1, TIME '08:00', 135, 82, 92, 37.6, 95),  (1, TIME '20:00', 132, 80, 88, 37.2, 96),
    (0, TIME '08:00', 130, 80, 84, 36.9, 97)) AS v(d, t, sys, dia, hr, temp, spo2);

-- Prescription hospitalière
INSERT INTO prescriptions (prescription_no, patient_id, prescriber_id, stay_id, status, issued_at, notes)
SELECT next_document_no('ORD'), s.patient_id, s.attending_doctor_id, s.id, 'active', s.admitted_at, 'Prescription d''hospitalisation'
  FROM stays s;
INSERT INTO prescription_lines (prescription_id, drug_id, dose, route, frequency, times_per_day, duration_days, quantity, instructions, position)
SELECT p.id, pg_temp.drg(l.code), l.dose, l.route::drug_route, l.freq, l.tpd, l.days, l.qty, l.instr, l.pos
  FROM prescriptions p CROSS JOIN (VALUES
    ('CEFT1G',  '1 g',          'iv',   '1 fois par jour',         1, 7, 7,  'En perfusion de 30 minutes', 1),
    ('GLU5',    '500 mL',       'iv',   '2 fois par jour',         2, 3, 6,  NULL, 2),
    ('PARA500', '2 comprimés',  'oral', '3 fois par jour si fièvre', 3, 5, 30, 'Maximum 6 comprimés par jour', 3),
    ('METF500', '1 comprimé',   'oral', '2 fois par jour',         2, 7, 14, 'Pendant les repas', 4),
    ('AMLO5',   '1 comprimé',   'oral', '1 fois par jour',         1, 7, 7,  NULL, 5)
  ) AS l(code, dose, route, freq, tpd, days, qty, instr, pos)
 WHERE p.stay_id IS NOT NULL;

-- Plan d'administration : prises passées (données) et à venir (prévues)
INSERT INTO medication_administrations (stay_id, patient_id, prescription_line_id, scheduled_at, status, administered_at, administered_by,
                                        dose_given, route, patient_barcode_ok, drug_barcode_ok, notes)
SELECT s.id, s.patient_id, l.id, x.sched,
       CASE WHEN x.sched < now() THEN 'given' ELSE 'scheduled' END::administration_status,
       CASE WHEN x.sched < now() THEN x.sched + INTERVAL '10 minutes' END,
       CASE WHEN x.sched < now() THEN pg_temp.stf('RAZAFINDRABE') END,
       CASE WHEN x.sched < now() THEN l.dose END, l.route,
       CASE WHEN x.sched < now() THEN true END, CASE WHEN x.sched < now() THEN true END, NULL
  FROM stays s JOIN prescriptions p ON p.stay_id = s.id JOIN prescription_lines l ON l.prescription_id = p.id
  JOIN drugs d ON d.id = l.drug_id
  CROSS JOIN LATERAL (
    SELECT pg_temp.at(dd, t) AS sched
      FROM generate_series(-2, 1) dd,
           unnest(CASE l.times_per_day WHEN 1 THEN ARRAY[TIME '08:00'] WHEN 2 THEN ARRAY[TIME '08:00', TIME '20:00'] END) t
  ) x
 WHERE d.code IN ('CEFT1G', 'METF500', 'AMLO5');

-- Un refus tracé
UPDATE medication_administrations ma SET status = 'refused', administered_at = NULL, administered_by = NULL, dose_given = NULL,
       patient_barcode_ok = NULL, drug_barcode_ok = NULL, notes = 'Patient nauséeux, refuse la prise du soir. Médecin informé.'
 WHERE ma.id = (SELECT ma2.id FROM medication_administrations ma2 JOIN prescription_lines l ON l.id = ma2.prescription_line_id
                 JOIN drugs d ON d.id = l.drug_id WHERE d.code = 'METF500' AND ma2.scheduled_at = pg_temp.at(-2, '20:00'));

-- Consommation du stock par le service (une sortie par jour et par produit, prises données)
INSERT INTO stock_movements (batch_id, movement_type, quantity, reference_type, reference_id, reason, performed_by, performed_at)
SELECT (SELECT b.id FROM stock_batches b WHERE b.drug_id = l.drug_id ORDER BY b.expiry_date LIMIT 1),
       'administration', -count(*)::int, 'stay', s.id, 'Consommation service hospitalisation',
       pg_temp.usr('infirmiere@mahavelogno.mg'), min(ma.administered_at)
  FROM medication_administrations ma JOIN prescription_lines l ON l.id = ma.prescription_line_id JOIN stays s ON s.id = ma.stay_id
 WHERE ma.status = 'given'
 GROUP BY l.drug_id, s.id, ma.administered_at::date;

INSERT INTO care_plan_items (stay_id, description, act_id, frequency, start_at, prescribed_by)
SELECT s.id, x.descr, pg_temp.act(x.act), x.freq, s.admitted_at, s.attending_doctor_id
  FROM stays s CROSS JOIN (VALUES
    ('Surveillance des constantes (TA, pouls, T°, SpO2)', NULL, 'Toutes les 12 heures'),
    ('Glycémie capillaire',                               NULL, '3 fois par jour avant les repas'),
    ('Pose et surveillance de la perfusion',              'PERF', '1 fois par jour')) AS x(descr, act, freq);

INSERT INTO nursing_acts (patient_id, stay_id, act_id, description, nurse_id, performed_at)
SELECT s.patient_id, s.id, pg_temp.act('PERF'), 'Pose de perfusion, cathéter avant-bras gauche', pg_temp.stf('RAZAFINDRABE'), pg_temp.at(-d, '07:50')
  FROM stays s CROSS JOIN generate_series(0, 2) d;

INSERT INTO nursing_notes (patient_id, stay_id, author_id, note_type, content, notify_doctor, acknowledged_by, acknowledged_at, created_at)
SELECT s.patient_id, s.id, pg_temp.stf('RAZAFINDRABE'), x.typ::nursing_note_type, x.txt, x.notify,
       CASE WHEN x.ack THEN s.attending_doctor_id END, CASE WHEN x.ack THEN x.at + INTERVAL '20 minutes' END, x.at
  FROM stays s CROSS JOIN (VALUES
    ('observation', 'Patient fébrile à l''arrivée, installé en position demi-assise. Oxygène non nécessaire.', false, false, pg_temp.at(-3, '18:00')),
    ('alert',       'Glycémie capillaire à 3,1 g/L avant le dîner.', true, true, pg_temp.at(-2, '18:30')),
    ('handover',    'Nuit calme, apyrétique depuis ce matin. Bonne tolérance de la perfusion.', false, false, pg_temp.at(-1, '07:00')),
    ('observation', 'Toux moins fréquente, mange la moitié de ses repas. Demande à voir sa fille.', true, false, pg_temp.at(0, '09:00'))
  ) AS x(typ, txt, notify, ack, at);

-- Facture du séjour en cours (brouillon, alimentée au fil de l'eau)
INSERT INTO invoices (invoice_no, facility_id, patient_id, stay_id, created_by, created_at)
SELECT next_document_no('FAC'), pg_temp.fac(), s.patient_id, s.id, pg_temp.usr('caisse@mahavelogno.mg'), s.admitted_at FROM stays s;
SELECT pg_temp.add_line(i.id, 'consultation', a.name, 1, a.price, a.id, 'consultation', s.origin_consultation_id)
  FROM invoices i JOIN stays s ON s.id = i.stay_id JOIN medical_acts a ON a.code = 'CONS-URG';
SELECT pg_temp.add_line(i.id, 'lab_test', t.name, 1, it.price, t.id, 'lab_request_item', it.id)
  FROM invoices i JOIN lab_requests r ON r.patient_id = i.patient_id
  JOIN lab_request_items it ON it.request_id = r.id JOIN lab_tests t ON t.id = it.test_id WHERE i.stay_id IS NOT NULL;
SELECT pg_temp.add_line(i.id, 'imaging', e.name, 1, r.price, e.id, 'imaging_request', r.id)
  FROM invoices i JOIN imaging_requests r ON r.patient_id = i.patient_id AND r.status = 'reported'
  JOIN imaging_exams e ON e.id = r.exam_id WHERE i.stay_id IS NOT NULL;
SELECT pg_temp.add_line(i.id, 'room_day', a.name || ' (' || x.nb || ' j)', x.nb, a.price, a.id, 'stay', s.id)
  FROM invoices i JOIN stays s ON s.id = i.stay_id
  CROSS JOIN (VALUES ('CH-STD', 1), ('CH-PRIV', 2)) AS x(code, nb) JOIN medical_acts a ON a.code = x.code;
-- Total provisoire du séjour (la facture reste en brouillon jusqu'à la sortie)
UPDATE invoices i SET subtotal = t.s, total = t.s, patient_share = t.s
  FROM (SELECT invoice_id, sum(line_total) s FROM invoice_lines GROUP BY invoice_id) t
 WHERE t.invoice_id = i.id AND i.stay_id IS NOT NULL;

-- =====================================================================
-- 11. Aujourd'hui et les prochains jours : RDV, file d'attente
-- =====================================================================
INSERT INTO appointments (facility_id, patient_id, staff_id, specialty_id, slot_start, slot_end, status, channel, reason, created_by, validated_by, validated_at,
                          cancelled_at, cancel_reason)
SELECT pg_temp.fac(), pg_temp.pat(x.ln), pg_temp.stf(x.doc), pg_temp.spe(x.spe),
       pg_temp.at(x.d, x.t), pg_temp.at(x.d, x.t) + make_interval(mins => x.dur),
       x.st::appointment_status, x.ch::booking_channel, x.reason,
       CASE WHEN x.ch IN ('web', 'mobile') THEN NULL ELSE pg_temp.usr('accueil@mahavelogno.mg') END,
       CASE WHEN x.st <> 'pending_validation' AND x.ch IN ('sms', 'whatsapp') THEN pg_temp.usr('accueil@mahavelogno.mg') END,
       CASE WHEN x.st <> 'pending_validation' AND x.ch IN ('sms', 'whatsapp') THEN now() END,
       CASE WHEN x.st = 'cancelled' THEN pg_temp.at(x.d - 1, '16:00') END,
       CASE WHEN x.st = 'cancelled' THEN 'Enfant malade, reporté par la mère' END
FROM (VALUES
  -- passés
  ('RASOANIRINA',      'RASOLOFO',       'GYN',  -5, TIME '10:00', 30, 'no_show',            'phone',  'Consultation gynécologique de contrôle'),
  ('RAKOTONDRABE',     'RANDRIANARISOA', 'PED',  -4, TIME '09:00', 15, 'cancelled',          'phone',  'Vaccination'),
  -- aujourd'hui
  ('RANDRIAMANANTENA', 'RAKOTOMALALA',   'MG',    0, TIME '08:00', 20, 'checked_in',         'web',    'Visite médicale annuelle'),
  ('RAKOTONDRABE',     'RANDRIANARISOA', 'PED',   0, TIME '08:30', 15, 'checked_in',         'phone',  'Diarrhée depuis 2 jours'),
  ('RASOANIRINA',      'RASOLOFO',       'GYN',   0, TIME '10:00', 30, 'confirmed',          'sms',    'Contrôle (RDV manqué la semaine dernière)'),
  ('RAKOTOBE',         'RAKOTOMALALA',   'MG',    0, TIME '14:00', 20, 'confirmed',          'mobile', 'Contrôle après paludisme'),
  -- à venir
  ('RANAIVO',          'RASOLOFO',       'GYN',   2, TIME '10:40', 30, 'planned',            'web',    'Résultat de l''échographie'),
  ('RAZAFY',           'ANDRIANJAFY',    'CARD',  9, TIME '09:00', 20, 'planned',            'phone',  'Suivi HTA à 1 mois'),
  ('ANDRIAMAHEFA',     'RANDRIANARISOA', 'PED',   1, TIME '15:00', 15, 'pending_validation', 'whatsapp', 'Contrôle toux'),
  ('RANDRIAMANANTENA', 'ANDRIANJAFY',    'CARD',  3, TIME '11:00', 20, 'pending_validation', 'sms',    'Douleurs thoraciques à l''effort')
) AS x(ln, doc, spe, d, t, dur, st, ch, reason);

INSERT INTO appointment_waitlist (facility_id, patient_id, staff_id, specialty_id, preferred_from, preferred_to, reason)
VALUES (pg_temp.fac(), pg_temp.pat('RAZAFY'), pg_temp.stf('ANDRIANJAFY'), pg_temp.spe('CARD'), CURRENT_DATE + 1, CURRENT_DATE + 5,
        'Souhaite un créneau plus tôt si désistement');

-- File d'attente du jour
INSERT INTO queue_tickets (facility_id, queue_date, ticket_no, patient_id, appointment_id, staff_id, department_id, priority, triage_level, reason,
                           status, arrived_at, called_at, call_count, started_at, created_by)
SELECT pg_temp.fac(), (now() AT TIME ZONE 'Indian/Antananarivo')::date, x.ticket, pg_temp.pat(x.ln),
       (SELECT a.id FROM appointments a WHERE a.patient_id = pg_temp.pat(x.ln) AND a.status = 'checked_in'),
       pg_temp.stf(x.doc), pg_temp.dept(x.dept), x.prio::queue_priority, x.triage, x.reason, x.st::queue_status,
       pg_temp.at(0, x.arr), CASE WHEN x.st <> 'waiting' THEN pg_temp.at(0, x.arr) + INTERVAL '10 minutes' END,
       CASE WHEN x.st <> 'waiting' THEN 1 ELSE 0 END,
       CASE WHEN x.st = 'in_consultation' THEN pg_temp.at(0, x.arr) + INTERVAL '12 minutes' END,
       pg_temp.usr('accueil@mahavelogno.mg')
FROM (VALUES
  ('A-001', 'RANDRIAMANANTENA', 'RAKOTOMALALA',   'MG',  'normal',   4, 'Visite médicale annuelle', 'in_consultation', TIME '07:55'),
  ('P-001', 'RAKOTONDRABE',     'RANDRIANARISOA', 'PED', 'priority', 3, 'Diarrhée, enfant de 3 ans', 'waiting',        TIME '08:20'),
  ('A-002', 'RAZAFY',           'RAKOTOMALALA',   'MG',  'normal',   5, 'Renouvellement d''ordonnance (sans RDV)', 'waiting', TIME '08:40')
) AS x(ticket, ln, doc, dept, prio, triage, reason, st, arr);

-- Consultation en cours (ouverte) pour le ticket A-001
INSERT INTO consultations (facility_id, patient_id, staff_id, appointment_id, queue_ticket_id, consultation_type, reason, status, started_at)
SELECT pg_temp.fac(), q.patient_id, q.staff_id, q.appointment_id, q.id, 'first_visit', 'Visite médicale annuelle (employeur)', 'open', q.started_at
  FROM queue_tickets q WHERE q.ticket_no = 'A-001';
SELECT pg_temp.vitals(c.patient_id, c.id, c.started_at, 128, 82, 72, 36.7, 99, 91.0, 176.0)
  FROM consultations c WHERE c.status = 'open';

-- =====================================================================
-- 12. Notifications, dépenses, documents
-- =====================================================================
INSERT INTO notifications (channel, template_code, patient_id, recipient, body, related_type, related_id, status, scheduled_at, attempts, sent_at, provider_ref)
SELECT 'sms', x.tpl, a.patient_id, p.phone,
       CASE x.tpl WHEN 'APPT_CONFIRMATION' THEN 'Centre Médical Mahavelogno : RDV confirmé le ' || to_char(a.slot_start AT TIME ZONE 'Indian/Antananarivo', 'DD/MM/YYYY')
                                                || ' à ' || to_char(a.slot_start AT TIME ZONE 'Indian/Antananarivo', 'HH24:MI') || ' avec Dr ' || s.last_name || '.'
                  ELSE 'Rappel : RDV le ' || to_char(a.slot_start AT TIME ZONE 'Indian/Antananarivo', 'DD/MM à HH24:MI') || ' au Centre Médical Mahavelogno avec Dr ' || s.last_name || '.' END,
       'appointment', a.id,
       CASE WHEN x.tpl = 'APPT_CONFIRMATION' THEN 'delivered' ELSE 'queued' END::notification_status,
       CASE WHEN x.tpl = 'APPT_CONFIRMATION' THEN a.created_at ELSE a.slot_start - INTERVAL '24 hours' END,
       CASE WHEN x.tpl = 'APPT_CONFIRMATION' THEN 1 ELSE 0 END,
       CASE WHEN x.tpl = 'APPT_CONFIRMATION' THEN a.created_at + INTERVAL '5 seconds' END,
       CASE WHEN x.tpl = 'APPT_CONFIRMATION' THEN 'SM' || substr(replace(a.id::text, '-', ''), 1, 12) END
  FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN staff s ON s.id = a.staff_id
 CROSS JOIN (VALUES ('APPT_CONFIRMATION'), ('APPT_REMINDER_24H')) AS x(tpl)
 WHERE a.status IN ('planned', 'confirmed') AND a.slot_start > now() AND p.phone IS NOT NULL;

INSERT INTO notifications (channel, template_code, patient_id, recipient, body, related_type, related_id, status, scheduled_at, attempts, last_attempt_at, error_message)
SELECT 'sms', 'LAB_RESULT_READY', r.patient_id, '+261340000000', 'Vos résultats d''analyses sont disponibles.', 'lab_request', r.id,
       'failed', r.completed_at, 3, r.completed_at + INTERVAL '30 minutes', 'Numéro injoignable (opérateur)'
  FROM lab_requests r WHERE r.patient_id = pg_temp.pat('RAMAROSON');

INSERT INTO expenses (facility_id, category, amount, expense_date, description, supplier_id, purchase_order_id, payment_method, recorded_by)
VALUES
  (pg_temp.fac(), 'drug_purchase', (SELECT total_amount FROM purchase_orders LIMIT 1), CURRENT_DATE - 95, 'Règlement commande médicaments',
   (SELECT id FROM suppliers WHERE code = 'FANASITRANA'), (SELECT id FROM purchase_orders LIMIT 1), 'bank_transfer', pg_temp.usr('finance@mahavelogno.mg')),
  (pg_temp.fac(), 'utilities',   850000, CURRENT_DATE - 10, 'Facture électricité et eau du mois', NULL, NULL, 'bank_transfer', pg_temp.usr('finance@mahavelogno.mg')),
  (pg_temp.fac(), 'consumables', 320000, CURRENT_DATE - 6,  'Gants, compresses, seringues',        NULL, NULL, 'cash',          pg_temp.usr('finance@mahavelogno.mg')),
  (pg_temp.fac(), 'maintenance', 150000, CURRENT_DATE - 2,  'Réparation climatiseur salle d''attente', NULL, NULL, 'mvola',     pg_temp.usr('finance@mahavelogno.mg'));

INSERT INTO documents (category, patient_id, owner_type, owner_id, file_name, mime_type, size_bytes, storage_key, sha256, uploaded_by)
SELECT 'imaging_image', r.patient_id, 'imaging_report', rep.id, 'radio-thorax-face.jpg', 'image/jpeg', 845213,
       'imaging/' || rep.id || '/radio-thorax-face.jpg', encode(digest(rep.id::text, 'sha256'), 'hex'), pg_temp.usr('labo@mahavelogno.mg')
  FROM imaging_requests r JOIN imaging_reports rep ON rep.request_id = r.id;

-- =====================================================================
-- 13. Historique de 3 mois d'activité
-- =====================================================================
SELECT setseed(0.2026);   -- même jeu de données à chaque installation

CREATE FUNCTION pg_temp.rnd(a INT, b INT) RETURNS INT LANGUAGE sql AS $$ SELECT a + floor(random() * (b - a + 1))::int $$;
CREATE FUNCTION pg_temp.pick(arr TEXT[]) RETURNS TEXT LANGUAGE sql AS $$ SELECT arr[1 + floor(random() * cardinality(arr))::int] $$;
CREATE FUNCTION pg_temp.wpick(codes TEXT[], w INT[]) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE r INT := floor(random() * (SELECT sum(x) FROM unnest(w) x))::int; acc INT := 0;
BEGIN
  FOR i IN 1 .. cardinality(codes) LOOP
    acc := acc + w[i];
    IF r < acc THEN RETURN codes[i]; END IF;
  END LOOP;
  RETURN codes[cardinality(codes)];
END $$;
CREATE FUNCTION pg_temp.phone() RETURNS TEXT LANGUAGE sql AS $$
  SELECT '+2613' || (ARRAY['2', '3', '4', '4', '4', '8'])[1 + floor(random() * 6)::int] || lpad(floor(random() * 10000000)::text, 7, '0')
$$;
CREATE FUNCTION pg_temp.digits(n INT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT string_agg(floor(random() * 10)::int::text, '') FROM generate_series(1, n)
$$;

-- Réapprovisionnement : commande fournisseur reçue si le stock disponible
-- à cette date ne couvre pas le besoin + le seuil
CREATE FUNCTION pg_temp.g_ensure(p_code TEXT, p_qty INT, p_at TIMESTAMPTZ) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_drug UUID := pg_temp.drg(p_code); v_reorder INT; v_cost NUMERIC; v_qty INT;
  v_po UUID; v_line UUID; v_batch UUID; v_sup UUID; v_recv TIMESTAMPTZ := p_at - INTERVAL '2 hours';
BEGIN
  SELECT reorder_level, round(unit_price * 0.6) INTO v_reorder, v_cost FROM drugs WHERE id = v_drug;
  -- assez en stock au total ET au moins un lot qui couvre la délivrance : rien à faire
  IF (SELECT COALESCE(sum(qty_on_hand - qty_reserved), 0) >= p_qty + v_reorder AND COALESCE(max(qty_on_hand - qty_reserved), 0) >= p_qty
        FROM stock_batches
       WHERE drug_id = v_drug AND received_at <= p_at AND expiry_date > p_at::date AND NOT is_quarantined) THEN
    RETURN;
  END IF;
  v_qty := ceil(greatest(v_reorder * 4, p_qty * 20) / 50.0)::int * 50;
  v_sup := (SELECT id FROM suppliers ORDER BY random() LIMIT 1);
  INSERT INTO purchase_orders (order_no, facility_id, supplier_id, status, ordered_at, expected_at, total_amount, created_by, approved_by, created_at)
  VALUES (next_document_no('CMD', pg_temp.fac()), pg_temp.fac(), v_sup, 'received', v_recv - INTERVAL '3 days', (v_recv - INTERVAL '1 day')::date,
          v_qty * v_cost, pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.usr('finance@mahavelogno.mg'), v_recv - INTERVAL '3 days')
  RETURNING id INTO v_po;
  INSERT INTO purchase_order_lines (purchase_order_id, drug_id, qty_ordered, qty_received, unit_cost)
  VALUES (v_po, v_drug, v_qty, v_qty, v_cost) RETURNING id INTO v_line;
  INSERT INTO stock_batches (facility_id, drug_id, batch_no, expiry_date, unit_cost, supplier_id, po_line_id, received_at)
  VALUES (pg_temp.fac(), v_drug, left(p_code, 3) || '-' || to_char(v_recv, 'YYMMDD') || '-' || pg_temp.digits(2),
          (v_recv + make_interval(days => pg_temp.rnd(420, 720)))::date, v_cost, v_sup, v_line, v_recv)
  RETURNING id INTO v_batch;
  INSERT INTO stock_movements (batch_id, movement_type, quantity, reference_type, reference_id, reason, performed_by, performed_at)
  VALUES (v_batch, 'receipt', v_qty, 'purchase_order_line', v_line, 'Réception commande fournisseur', pg_temp.usr('pharmacie@mahavelogno.mg'), v_recv);
  INSERT INTO expenses (facility_id, category, amount, expense_date, description, supplier_id, purchase_order_id, payment_method, recorded_by)
  VALUES (pg_temp.fac(), 'drug_purchase', v_qty * v_cost, v_recv::date, 'Commande ' || (SELECT name FROM drugs WHERE id = v_drug),
          v_sup, v_po, 'bank_transfer', pg_temp.usr('finance@mahavelogno.mg'));
END $$;

-- Délivrance à une date donnée (lot FEFO disponible à cette date)
CREATE FUNCTION pg_temp.g_dispense(p_disp UUID, p_code TEXT, p_qty INT, p_line UUID, p_at TIMESTAMPTZ, p_type stock_movement_type DEFAULT 'dispensation')
RETURNS NUMERIC LANGUAGE plpgsql AS $$
DECLARE v_batch UUID; v_price NUMERIC; v_dl UUID := gen_random_uuid();
BEGIN
  PERFORM pg_temp.g_ensure(p_code, p_qty, p_at);
  SELECT id INTO v_batch FROM stock_batches
   WHERE drug_id = pg_temp.drg(p_code) AND received_at <= p_at AND expiry_date > p_at::date
     AND NOT is_quarantined AND qty_on_hand - qty_reserved >= p_qty
   ORDER BY expiry_date LIMIT 1;
  SELECT unit_price INTO v_price FROM drugs WHERE code = p_code;
  IF p_disp IS NOT NULL THEN
    INSERT INTO dispensation_lines (id, dispensation_id, prescription_line_id, drug_id, batch_id, quantity, unit_price)
    VALUES (v_dl, p_disp, p_line, pg_temp.drg(p_code), v_batch, p_qty, v_price);
  END IF;
  INSERT INTO stock_movements (batch_id, movement_type, quantity, reference_type, reference_id, reason, performed_by, performed_at)
  VALUES (v_batch, p_type, -p_qty, CASE WHEN p_disp IS NOT NULL THEN 'dispensation_line' ELSE 'prescription_line' END,
          CASE WHEN p_disp IS NOT NULL THEN v_dl ELSE p_line END,
          CASE WHEN p_type = 'dispensation' THEN 'Délivrance patient' ELSE 'Consommation service hospitalisation' END,
          pg_temp.usr(CASE WHEN p_type = 'dispensation' THEN 'pharmacie@mahavelogno.mg' ELSE 'infirmiere@mahavelogno.mg' END), p_at);
  IF p_line IS NOT NULL THEN
    UPDATE prescription_lines SET quantity_dispensed = least(quantity, quantity_dispensed + p_qty) WHERE id = p_line;
  END IF;
  RETURN v_price * p_qty;
END $$;

-- Résultat de labo validé, bornes et alerte calculées selon sexe et âge
CREATE FUNCTION pg_temp.g_result(p_req UUID, p_item_code TEXT, p_code TEXT, p_num NUMERIC, p_txt TEXT, p_sample UUID, p_at TIMESTAMPTZ)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_pat patients; v_rr lab_reference_ranges; v_test lab_tests; v_flag result_flag; v_item UUID;
BEGIN
  SELECT p.* INTO v_pat FROM patients p JOIN lab_requests r ON r.patient_id = p.id WHERE r.id = p_req;
  SELECT * INTO v_test FROM lab_tests WHERE code = p_code;
  SELECT id INTO v_item FROM lab_request_items WHERE request_id = p_req AND test_id = pg_temp.lab(p_item_code);
  SELECT * INTO v_rr FROM lab_reference_ranges
   WHERE test_id = v_test.id AND (sex IS NULL OR sex = v_pat.sex)
     AND (p_at::date - v_pat.dob) BETWEEN age_min_days AND age_max_days LIMIT 1;
  v_flag := CASE
    WHEN p_txt IS NOT NULL THEN CASE WHEN p_txt = COALESCE(v_rr.reference_text, 'Négatif') THEN 'normal' ELSE 'abnormal' END
    WHEN v_rr.id IS NULL THEN NULL
    WHEN p_num < v_rr.critical_low  THEN 'critical_low'
    WHEN p_num > v_rr.critical_high THEN 'critical_high'
    WHEN p_num < v_rr.low  THEN 'low'
    WHEN p_num > v_rr.high THEN 'high'
    ELSE 'normal' END;
  INSERT INTO lab_results (request_item_id, test_id, patient_id, sample_id, value_numeric, value_text, unit, ref_low, ref_high, ref_text,
                           flag, status, entered_by, entered_at, validated_by, validated_at, prescriber_notified_at)
  VALUES (v_item, v_test.id, v_pat.id, p_sample, p_num, p_txt, v_test.unit, v_rr.low, v_rr.high, v_rr.reference_text, v_flag, 'validated',
          pg_temp.stf('RAKOTONIRINA'), p_at - INTERVAL '20 minutes', pg_temp.stf('RAMANANTSOA'), p_at,
          CASE WHEN v_flag NOT IN ('normal') THEN p_at END);
END $$;

-- ---------------------------------------------------------------------
-- 13.1 Patients (≈ 170) inscrits au cours des 4 derniers mois
-- ---------------------------------------------------------------------
CREATE TEMP TABLE g_pat (id UUID, sex sex_code, dob DATE, created TIMESTAMPTZ, phone TEXT, guardian_phone TEXT, insured UUID, coverage NUMERIC) ON COMMIT DROP;

DO $$
DECLARE
  v_ln TEXT[] := ARRAY['RAKOTO','RABE','RASOA','RANDRIA','RAKOTOARISOA','RANDRIANASOLO','RAZAFINDRAKOTO','RAHARISON','RAKOTONDRAZAKA',
                       'RAJAONARIVELO','RANDRIAMAMPIANINA','RAZAFIMAHATRATRA','RAVELOSON','RANDRIANARIVONY','RAKOTOMANGA','RASOLONIAINA',
                       'ANDRIANAIVO','RAZANAMPARANY','RATSIMBAZAFY','RAMANANA','RAKOTOZAFY','RAJAONAH','RABEMANANJARA','RANDRIANJAKA',
                       'RAZAFINDRATSIMA','RATOVONIRINA','RAKOTOVELO','RASOAMANARIVO','RAFANOMEZANTSOA','RAHAINGOSOA','ANDRIAMIHAJA',
                       'RANDRIANTSOA','RAZAKAMANANA','RAVOAJANAHARY','RAKOTONIAINA','RAJAOFERA','RAMIANDRISOA','RANDRIANANTENAINA'];
  v_fm TEXT[] := ARRAY['Hery','Andry','Rivo','Tojo','Mamy','Faly','Haja','Toky','Lova','Rado','Njaka','Fanilo','Mickaël','Jean Paul',
                       'Tahina','Fenosoa','Hasina','Nantenaina','Tiana','Ony','Mahery','Sitraka','Christian','Fitahiana','Hasimbola'];
  v_ff TEXT[] := ARRAY['Lalao','Voahirana','Hanitra','Nirina','Fara','Miora','Sarobidy','Tsiky','Volatiana','Ravaka','Mialy','Fanja',
                       'Hanta','Holy','Noro','Lantoniaina','Malala','Hasina','Vonjy','Marie Claire','Domoina','Fy','Tantely','Onja','Zo'];
  v_fkt TEXT[] := ARRAY['Ambanidia','Ankorondrano','Isotry','Andravoahangy','Ampefiloha','Analakely','67 Ha','Ambohijatovo','Mahamasina',
                        'Antanimena','Behoririka','Ankadifotsy','Anosibe','Andohalo','Ambohipo','Ankatso','Ivandry','Ambatobe',
                        'Ampandrana','Tsaralalana','Antsahavola','Andraharo','Ambodivona','Itaosy','Ambohimanarina'];
  v_jobs TEXT[] := ARRAY['Commerçant(e)','Enseignant(e)','Fonctionnaire','Chauffeur','Agent de sécurité','Couturière','Étudiant(e)',
                         'Cultivateur','Employé(e) de bureau','Infirmier(ère)','Mécanicien','Gargotier(ère)','Sans emploi','Retraité(e)','Tireur de pousse-pousse'];
  v_id UUID; v_sex sex_code; v_age INT; v_dob DATE; v_created TIMESTAMPTZ; v_phone TEXT; v_gphone TEXT; v_ins UUID; v_cov NUMERIC; v_ln1 TEXT; r FLOAT;
BEGIN
  FOR i IN 1 .. 170 LOOP
    v_sex := CASE WHEN random() < 0.54 THEN 'F' ELSE 'M' END;
    r := random();
    v_age := CASE WHEN r < 0.24 THEN pg_temp.rnd(0, 14) WHEN r < 0.31 THEN pg_temp.rnd(15, 19)
                  WHEN r < 0.84 THEN pg_temp.rnd(20, 59) ELSE pg_temp.rnd(60, 85) END;
    v_dob := CURRENT_DATE - (v_age * 365 + pg_temp.rnd(0, 364));
    v_created := pg_temp.at(-pg_temp.rnd(92, 125), TIME '07:30' + make_interval(mins => pg_temp.rnd(0, 540)));
    IF i > 120 THEN v_created := pg_temp.at(-pg_temp.rnd(2, 90), TIME '07:30' + make_interval(mins => pg_temp.rnd(0, 540))); END IF;
    v_ln1 := pg_temp.pick(v_ln);
    v_phone := CASE WHEN v_age >= 16 AND random() < 0.92 THEN pg_temp.phone() END;
    v_gphone := CASE WHEN v_age < 16 THEN pg_temp.phone() END;
    v_ins := NULL; v_cov := 0;
    IF v_age >= 18 AND v_age < 65 AND random() < 0.22 THEN
      SELECT id, default_coverage_pct INTO v_ins, v_cov FROM insurers ORDER BY random() LIMIT 1;
    END IF;

    INSERT INTO patients (patient_no, last_name, first_name, dob, sex, national_id, phone, address, fokontany, city, region,
                          occupation, marital_status, preferred_language, registered_facility_id, created_by, created_at)
    VALUES (next_document_no('PAT'), v_ln1,
            pg_temp.pick(CASE WHEN v_sex = 'F' THEN v_ff ELSE v_fm END) || CASE WHEN random() < 0.3 THEN ' ' || pg_temp.pick(CASE WHEN v_sex = 'F' THEN v_ff ELSE v_fm END) ELSE '' END,
            v_dob, v_sex,
            CASE WHEN v_age >= 18 THEN CASE WHEN v_sex = 'M' THEN '1' ELSE '1' END || pg_temp.digits(11) END,
            v_phone, 'Lot ' || pg_temp.pick(ARRAY['II','III','IV','V','VI']) || ' ' || pg_temp.pick(ARRAY['A','B','G','K','M']) || ' ' || pg_temp.rnd(1, 250),
            pg_temp.pick(v_fkt), 'Antananarivo', 'Analamanga',
            CASE WHEN v_age >= 18 THEN CASE WHEN v_age >= 62 THEN 'Retraité(e)' ELSE pg_temp.pick(v_jobs) END WHEN v_age >= 6 THEN 'Élève' END,
            CASE WHEN v_age < 20 THEN 'single' ELSE (ARRAY['married','married','married','single','cohabiting','widowed'])[pg_temp.rnd(1, 6)] END::marital_status,
            CASE WHEN random() < 0.6 THEN 'mg' ELSE 'fr' END,
            pg_temp.fac(), pg_temp.usr('accueil@mahavelogno.mg'), v_created)
    RETURNING id INTO v_id;

    IF v_age < 16 THEN
      INSERT INTO patient_contacts (patient_id, full_name, relationship, phone, is_legal_guardian)
      VALUES (v_id, v_ln1 || ' ' || pg_temp.pick(CASE WHEN random() < 0.7 THEN v_ff ELSE v_fm END), CASE WHEN random() < 0.7 THEN 'Mère' ELSE 'Père' END, v_gphone, true);
    ELSIF random() < 0.5 THEN
      INSERT INTO patient_contacts (patient_id, full_name, relationship, phone, is_legal_guardian)
      VALUES (v_id, pg_temp.pick(v_ln) || ' ' || pg_temp.pick(v_ff), pg_temp.pick(ARRAY['Conjoint(e)','Frère','Sœur','Fils','Fille']), pg_temp.phone(), false);
    END IF;
    IF v_ins IS NOT NULL THEN
      INSERT INTO patient_insurances (patient_id, insurer_id, policy_no, coverage_pct, valid_from)
      VALUES (v_id, v_ins, upper(left((SELECT code FROM insurers WHERE id = v_ins), 3)) || '-' || pg_temp.digits(6), v_cov, v_created::date - pg_temp.rnd(30, 700));
    END IF;
    INSERT INTO patient_consents (patient_id, consent_type, granted, method, collected_by, collected_at) VALUES
      (v_id, 'data_processing', true, 'paper', pg_temp.usr('accueil@mahavelogno.mg'), v_created),
      (v_id, 'sms_contact', random() < 0.9, 'paper', pg_temp.usr('accueil@mahavelogno.mg'), v_created);
    UPDATE medical_records SET blood_group = (ARRAY['O+','O+','O+','A+','A+','B+','B+','AB+','O-','A-','unknown','unknown'])[pg_temp.rnd(1, 12)]::blood_group
     WHERE patient_id = v_id;
    IF v_age >= 40 AND random() < 0.22 THEN
      INSERT INTO medical_history (patient_id, history_type, icd10_code, label, onset_date, is_chronic, recorded_by, recorded_at)
      VALUES (v_id, 'medical', 'I10', 'Hypertension artérielle', CURRENT_DATE - pg_temp.rnd(400, 4000), true, pg_temp.usr('dr.andrianjafy@mahavelogno.mg'), v_created);
    END IF;
    IF v_age >= 40 AND random() < 0.12 THEN
      INSERT INTO medical_history (patient_id, history_type, icd10_code, label, onset_date, is_chronic, recorded_by, recorded_at)
      VALUES (v_id, 'medical', 'E11.9', 'Diabète de type 2', CURRENT_DATE - pg_temp.rnd(400, 4000), true, pg_temp.usr('dr.andrianjafy@mahavelogno.mg'), v_created);
    END IF;
    IF random() < 0.05 THEN
      INSERT INTO allergies (patient_id, allergen_type, substance, reaction, severity, recorded_by, recorded_at)
      VALUES (v_id, 'drug', pg_temp.pick(ARRAY['amoxicilline','sulfaméthoxazole/triméthoprime','ibuprofène']),
              pg_temp.pick(ARRAY['Éruption cutanée','Urticaire','Démangeaisons','Gonflement du visage']), 'moderate', pg_temp.usr('dr.rakotomalala@mahavelogno.mg'), v_created);
    END IF;

    INSERT INTO g_pat VALUES (v_id, v_sex, v_dob, v_created, v_phone, v_gphone, v_ins, v_cov);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 13.2 Hospitalisations terminées (paludisme grave, pneumopathies)
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_p g_pat; v_day DATE; v_len INT; v_bed TEXT; v_doc UUID; v_cons UUID; v_stay UUID; v_presc UUID; v_line UUID; v_inv UUID;
  v_adm TIMESTAMPTZ; v_dis TIMESTAMPTZ; v_child BOOLEAN; v_dx TEXT; v_amount NUMERIC; v_due NUMERIC; v_rx RECORD; v_pos INT;
BEGIN
  FOR i IN 0 .. 6 LOOP
    v_day := (now() AT TIME ZONE 'Indian/Antananarivo')::date - 85 + i * 11;
    v_child := i IN (1, 4);
    v_len := pg_temp.rnd(2, 5);
    v_bed := CASE WHEN v_child THEN '201-' || CASE WHEN i = 1 THEN 'A' ELSE 'B' END ELSE (ARRAY['101-B', '102-A', '101-B', '102-A', '101-B', '102-A', '101-B'])[i + 1] END;
    v_dx := CASE WHEN i % 2 = 0 THEN 'J18.9' ELSE 'B50.9' END;
    SELECT * INTO v_p FROM g_pat g
     WHERE g.created < (v_day + TIME '08:00') AT TIME ZONE 'Indian/Antananarivo'
       AND CASE WHEN v_child THEN v_day - g.dob < 12 * 365 ELSE v_day - g.dob > 25 * 365 END
     ORDER BY random() LIMIT 1;
    v_doc := CASE WHEN v_child THEN pg_temp.stf('RANDRIANARISOA') ELSE pg_temp.stf('RAKOTOMALALA') END;
    v_adm := (v_day + TIME '11:30') AT TIME ZONE 'Indian/Antananarivo';
    v_dis := (v_day + v_len + TIME '10:00') AT TIME ZONE 'Indian/Antananarivo';

    INSERT INTO consultations (facility_id, patient_id, staff_id, consultation_type, reason, clinical_exam, conclusion, status, started_at, closed_at)
    VALUES (pg_temp.fac(), v_p.id, v_doc, 'emergency',
            CASE v_dx WHEN 'J18.9' THEN 'Fièvre, toux et difficulté à respirer' ELSE 'Fièvre élevée, vomissements, grande fatigue' END,
            CASE v_dx WHEN 'J18.9' THEN 'Fébrile, polypnée, crépitants à l''auscultation.' ELSE 'Fébrile, vomissements répétés, ne peut pas avaler les comprimés.' END,
            CASE v_dx WHEN 'J18.9' THEN 'Pneumopathie : hospitalisation pour antibiothérapie.' ELSE 'Paludisme avec vomissements : hospitalisation, perfusion.' END,
            'closed', v_adm - INTERVAL '50 minutes', v_adm - INTERVAL '20 minutes')
    RETURNING id INTO v_cons;
    INSERT INTO consultation_diagnoses (consultation_id, patient_id, icd10_code, is_primary, created_at) VALUES (v_cons, v_p.id, v_dx, true, v_adm);
    PERFORM pg_temp.vitals(v_p.id, v_cons, v_adm - INTERVAL '45 minutes', CASE WHEN v_child THEN NULL ELSE 118 END, CASE WHEN v_child THEN NULL ELSE 72 END,
                           CASE WHEN v_child THEN 132 ELSE 108 END, 39.4, CASE WHEN v_dx = 'J18.9' THEN 92 ELSE 97 END,
                           CASE WHEN v_child THEN 16.0 ELSE 62.0 END, CASE WHEN v_child THEN 102.0 ELSE 165.0 END);

    INSERT INTO stays (stay_no, facility_id, patient_id, department_id, origin_consultation_id, requested_by, attending_doctor_id, admission_type,
                       status, reason, requested_at, admitted_at, admitted_by, discharged_at, discharge_type, discharge_summary, discharged_by)
    VALUES (next_document_no('HOS'), pg_temp.fac(), v_p.id, pg_temp.dept(CASE WHEN v_child THEN 'PED' ELSE 'HOSP' END), v_cons, v_doc, v_doc, 'emergency',
            'discharged', (SELECT label FROM icd10_codes WHERE code = v_dx), v_adm - INTERVAL '20 minutes', v_adm, pg_temp.usr('accueil@mahavelogno.mg'),
            v_dis, 'home',
            'Évolution favorable sous traitement. Apyrétique depuis 48 heures. Sortie avec traitement oral et contrôle dans 7 jours.', v_doc)
    RETURNING id INTO v_stay;
    INSERT INTO bed_assignments (stay_id, bed_id, start_at, end_at, reason, assigned_by)
    VALUES (v_stay, (SELECT id FROM beds WHERE label = v_bed), v_adm, v_dis, 'Admission', pg_temp.usr('accueil@mahavelogno.mg'));
    PERFORM pg_temp.vitals(v_p.id, NULL, v_adm + make_interval(days => k), CASE WHEN v_child THEN NULL ELSE 120 END, CASE WHEN v_child THEN NULL ELSE 74 END,
                           100 - k * 6, round((38.8 - k * 0.6)::numeric, 1), 95 + least(k, 3),
                           CASE WHEN v_child THEN 16.0 ELSE 62.0 END, CASE WHEN v_child THEN 102.0 ELSE 165.0 END, v_stay)
      FROM generate_series(1, v_len - 1) k;

    INSERT INTO prescriptions (prescription_no, patient_id, prescriber_id, stay_id, status, issued_at, notes)
    VALUES (next_document_no('ORD'), v_p.id, v_doc, v_stay, 'dispensed', v_adm, 'Prescription d''hospitalisation')
    RETURNING id INTO v_presc;
    INSERT INTO invoices (invoice_no, facility_id, patient_id, stay_id, patient_insurance_id, created_by, created_at)
    VALUES (next_document_no('FAC'), pg_temp.fac(), v_p.id, v_stay, (SELECT id FROM patient_insurances WHERE patient_id = v_p.id LIMIT 1),
            pg_temp.usr('caisse@mahavelogno.mg'), v_adm)
    RETURNING id INTO v_inv;
    PERFORM pg_temp.add_line(v_inv, 'consultation', a.name, 1, a.price, a.id, 'consultation', v_cons) FROM medical_acts a WHERE a.code = 'CONS-URG';

    v_pos := 0;
    FOR v_rx IN SELECT * FROM (VALUES
        ('J18.9', false, 'AMOX500', 42, '2 gélules', 'iv'::text, '3 fois par jour', 3, 7),
        ('J18.9', true,  'AMOX500', 14, '1 gélule',  'oral',     '2 fois par jour', 2, 7),
        ('B50.9', false, 'ALU20',   24, '4 comprimés', 'oral',   '2 fois par jour', 2, 3),
        ('B50.9', true,  'ALU20',   12, '2 comprimés', 'oral',   '2 fois par jour', 2, 3),
        ('*',     false, 'GLU5',     4, '500 mL',    'iv',       '2 fois par jour', 2, 2),
        ('*',     true,  'GLU5',     2, '250 mL',    'iv',       '1 fois par jour', 1, 2),
        ('*',     false, 'PARA500', 18, '2 comprimés', 'oral',   '3 fois par jour si fièvre', 3, 3),
        ('*',     true,  'PARA500',  6, '1/2 comprimé', 'oral',  '3 fois par jour si fièvre', 3, 3)
      ) AS x(dx, child, code, qty, dose, route, freq, tpd, days)
      WHERE x.dx IN (v_dx, '*') AND x.child = v_child
    LOOP
      v_pos := v_pos + 1;
      INSERT INTO prescription_lines (prescription_id, drug_id, dose, route, frequency, times_per_day, duration_days, quantity, position)
      VALUES (v_presc, pg_temp.drg(v_rx.code), v_rx.dose, CASE WHEN v_rx.code = 'AMOX500' THEN 'oral' ELSE v_rx.route END::drug_route,
              v_rx.freq, v_rx.tpd, v_rx.days, v_rx.qty, v_pos)
      RETURNING id INTO v_line;
      v_amount := pg_temp.g_dispense(NULL, v_rx.code, v_rx.qty, v_line, v_adm + INTERVAL '30 minutes', 'administration');
      PERFORM pg_temp.add_line(v_inv, 'drug', d.name, v_rx.qty, d.unit_price, d.id, 'prescription_line', v_line) FROM drugs d WHERE d.code = v_rx.code;
    END LOOP;
    PERFORM pg_temp.add_line(v_inv, 'nursing', a.name, v_len, a.price, a.id, 'stay', v_stay) FROM medical_acts a WHERE a.code = 'PERF';
    PERFORM pg_temp.add_line(v_inv, 'room_day', a.name || ' (' || v_len || ' j)', v_len, a.price, a.id, 'stay', v_stay) FROM medical_acts a WHERE a.code = 'CH-STD';
    PERFORM pg_temp.issue_invoice(v_inv, COALESCE(v_p.coverage, 0), v_dis - INTERVAL '30 minutes');
    SELECT patient_share INTO v_due FROM invoices WHERE id = v_inv;
    IF v_due > 0 THEN
      PERFORM pg_temp.pay(v_inv, 'cash', round(v_due * 0.4 / 1000) * 1000, v_adm + INTERVAL '1 hour');           -- avance à l'admission
      PERFORM pg_temp.pay(v_inv, CASE WHEN COALESCE(v_p.phone, v_p.guardian_phone) IS NOT NULL THEN 'mvola' ELSE 'cash' END::payment_method,
                          v_due - round(v_due * 0.4 / 1000) * 1000, v_dis - INTERVAL '15 minutes',
                          COALESCE(v_p.phone, v_p.guardian_phone),
                          CASE WHEN COALESCE(v_p.phone, v_p.guardian_phone) IS NOT NULL THEN pg_temp.digits(10) END);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 13.3 Journées de consultation (lundi au samedi matin) sur 90 jours
-- ---------------------------------------------------------------------
DO $$
DECLARE
  v_day DATE; v_dow INT; v_doc RECORD; v_n INT; v_slot INT; v_k INT;
  v_start TIMESTAMPTZ; v_end TIMESTAMPTZ; v_p g_pat; v_age INT; v_dx TEXT; v_fever BOOLEAN;
  v_appt UUID; v_ticket UUID; v_cons UUID; v_presc UUID; v_disp UUID; v_inv UUID; v_req UUID; v_sample UUID; v_img UUID;
  v_cnt JSONB; v_prefix TEXT; v_no INT; v_w NUMERIC; v_h NUMERIC; v_sys INT; v_dia INT; v_temp NUMERIC;
  v_line UUID; v_rx RECORD; v_paid NUMERIC; v_due NUMERIC; v_method payment_method; v_phone TEXT; v_pos INT;
  v_act TEXT; v_has_appt BOOLEAN; v_chronic TEXT; v_ech INT := 0; v_when TIMESTAMPTZ; r FLOAT;
BEGIN
  FOR d IN REVERSE 90 .. 1 LOOP
    v_day := (now() AT TIME ZONE 'Indian/Antananarivo')::date - d;
    v_dow := EXTRACT(ISODOW FROM v_day);
    CONTINUE WHEN v_dow = 7 OR (EXTRACT(MONTH FROM v_day) = 11 AND EXTRACT(DAY FROM v_day) = 1);   -- dimanches, Toussaint
    v_cnt := '{}';

    -- ventes au comptoir de la pharmacie (sans ordonnance)
    IF d >= 3 THEN
      FOR j IN 1 .. pg_temp.rnd(1, 4) LOOP
        v_when := ((v_day + TIME '08:15') + make_interval(mins => pg_temp.rnd(0, 520))) AT TIME ZONE 'Indian/Antananarivo';
        v_act := pg_temp.wpick(ARRAY['PARA500', 'SRO', 'IBU400', 'FERFOL'], ARRAY[50, 20, 20, 10]);
        v_no := CASE v_act WHEN 'PARA500' THEN 10 * pg_temp.rnd(1, 2) WHEN 'SRO' THEN pg_temp.rnd(2, 5) WHEN 'IBU400' THEN 10 ELSE 30 END;
        INSERT INTO dispensations (dispensation_no, facility_id, pharmacist_id, status, prepared_at, dispensed_at, notes)
        VALUES (next_document_no('DSP'), pg_temp.fac(), pg_temp.stf('RAVELOJAONA'), 'dispensed', v_when, v_when + INTERVAL '3 minutes', 'Vente comptoir')
        RETURNING id INTO v_disp;
        PERFORM pg_temp.g_dispense(v_disp, v_act, v_no, NULL, v_when);
        INSERT INTO invoices (invoice_no, facility_id, created_by, created_at)
        VALUES (next_document_no('FAC'), pg_temp.fac(), pg_temp.usr('caisse@mahavelogno.mg'), v_when) RETURNING id INTO v_inv;
        PERFORM pg_temp.add_line(v_inv, 'drug', dr.name, dl.quantity, dl.unit_price, dr.id, 'dispensation_line', dl.id)
           FROM dispensation_lines dl JOIN drugs dr ON dr.id = dl.drug_id WHERE dl.dispensation_id = v_disp;
        PERFORM pg_temp.issue_invoice(v_inv, 0, v_when + INTERVAL '4 minutes');
        PERFORM pg_temp.pay(v_inv, 'cash', (SELECT patient_share FROM invoices WHERE id = v_inv), v_when + INTERVAL '5 minutes');
      END LOOP;
    END IF;

    FOR v_doc IN
      SELECT s.id, s.last_name, sp.code AS spe FROM staff s JOIN specialties sp ON sp.id = s.specialty_id
       WHERE s.staff_type = 'doctor' ORDER BY s.last_name
    LOOP
      CONTINUE WHEN v_dow = 6 AND v_doc.spe <> 'MG';
      v_n := CASE v_doc.spe WHEN 'MG' THEN pg_temp.rnd(7, 13) WHEN 'PED' THEN pg_temp.rnd(5, 9) ELSE pg_temp.rnd(2, 5) END;
      IF v_dow = 6 THEN v_n := pg_temp.rnd(4, 7); END IF;
      v_slot := CASE v_doc.spe WHEN 'PED' THEN 15 WHEN 'GYN' THEN 30 ELSE 20 END;
      v_k := 0;
      v_prefix := CASE v_doc.spe WHEN 'MG' THEN 'A' WHEN 'PED' THEN 'P' WHEN 'GYN' THEN 'G' ELSE 'C' END;

      FOR i IN 1 .. v_n LOOP
        -- créneau suivant (08:00-12:00 puis 14:00-17:00), en évitant les RDV déjà posés
        LOOP
          v_start := ((v_day + TIME '08:00') + make_interval(mins => v_k * v_slot + CASE WHEN v_k * v_slot >= 240 THEN 120 ELSE 0 END)) AT TIME ZONE 'Indian/Antananarivo';
          v_end := v_start + make_interval(mins => v_slot);
          v_k := v_k + 1;
          EXIT WHEN NOT EXISTS (SELECT 1 FROM appointments a WHERE a.staff_id = v_doc.id
                                  AND tstzrange(a.slot_start, a.slot_end) && tstzrange(v_start, v_end)
                                  AND a.status NOT IN ('cancelled', 'rescheduled', 'no_show'));
        END LOOP;
        EXIT WHEN (v_end AT TIME ZONE 'Indian/Antananarivo')::time > TIME '17:00';

        -- patient adapté à la spécialité
        SELECT * INTO v_p FROM g_pat g
         WHERE g.created <= v_start
           AND CASE v_doc.spe
                 WHEN 'PED'  THEN v_day - g.dob < 15 * 365
                 WHEN 'GYN'  THEN g.sex = 'F' AND v_day - g.dob BETWEEN 16 * 365 AND 50 * 365
                 WHEN 'CARD' THEN v_day - g.dob > 35 * 365
                 ELSE v_day - g.dob >= 15 * 365 END
         ORDER BY random() LIMIT 1;
        CONTINUE WHEN v_p.id IS NULL;
        v_age := (v_day - v_p.dob) / 365;
        v_has_appt := random() < 0.55;

        -- RDV non honoré : créneau perdu
        IF v_has_appt AND random() < 0.07 THEN
          INSERT INTO appointments (facility_id, patient_id, staff_id, specialty_id, slot_start, slot_end, status, channel, reason, created_by, created_at)
          VALUES (pg_temp.fac(), v_p.id, v_doc.id, pg_temp.spe(v_doc.spe), v_start, v_end, 'no_show',
                  pg_temp.pick(ARRAY['phone','phone','web','sms'])::booking_channel, 'Consultation', pg_temp.usr('accueil@mahavelogno.mg'),
                  v_start - make_interval(days => pg_temp.rnd(1, 10)));
          CONTINUE;
        END IF;

        v_dx := CASE v_doc.spe
          WHEN 'MG'   THEN pg_temp.wpick(ARRAY['B50.9','J06.9','A09','K29.7','N39.0','I10','E11.9','D50.9','Z00.0'], ARRAY[18,22,12,10,8,12,6,4,8])
          WHEN 'PED'  THEN pg_temp.wpick(ARRAY['J06.9','A09','B50.9','D50.9'], ARRAY[45,25,20,10])
          WHEN 'GYN'  THEN pg_temp.wpick(ARRAY['Z34.9','N39.0','Z00.0'], ARRAY[55,25,20])
          ELSE pg_temp.wpick(ARRAY['I10','E11.9'], ARRAY[70,30]) END;
        v_fever := v_dx = 'B50.9' OR (v_dx = 'J06.9' AND random() < 0.6);

        v_appt := NULL;
        IF v_has_appt THEN
          INSERT INTO appointments (facility_id, patient_id, staff_id, specialty_id, slot_start, slot_end, status, channel, reason, created_by, created_at)
          VALUES (pg_temp.fac(), v_p.id, v_doc.id, pg_temp.spe(v_doc.spe), v_start, v_end, 'completed',
                  pg_temp.pick(ARRAY['phone','phone','phone','web','mobile','sms','walk_in'])::booking_channel,
                  CASE v_dx WHEN 'Z34.9' THEN 'Consultation prénatale' WHEN 'I10' THEN 'Suivi tension' WHEN 'E11.9' THEN 'Suivi diabète'
                            WHEN 'Z00.0' THEN 'Visite médicale' ELSE 'Consultation' END,
                  pg_temp.usr('accueil@mahavelogno.mg'), v_start - make_interval(days => pg_temp.rnd(1, 14)))
          RETURNING id INTO v_appt;
          IF v_p.phone IS NOT NULL OR v_p.guardian_phone IS NOT NULL THEN
            INSERT INTO notifications (channel, template_code, patient_id, recipient, body, related_type, related_id, status, scheduled_at, attempts, sent_at, provider_ref, created_at)
            VALUES ('sms', 'APPT_REMINDER_24H', v_p.id, COALESCE(v_p.phone, v_p.guardian_phone),
                    'Rappel : RDV demain ' || to_char(v_start AT TIME ZONE 'Indian/Antananarivo', 'HH24:MI') || ' au Centre Médical Mahavelogno avec Dr ' || v_doc.last_name || '.',
                    'appointment', v_appt, CASE WHEN random() < 0.95 THEN 'delivered' ELSE 'failed' END::notification_status,
                    v_start - INTERVAL '24 hours', 1, v_start - INTERVAL '24 hours' + INTERVAL '4 seconds', 'SM' || pg_temp.digits(12), v_start - INTERVAL '24 hours');
          END IF;
        END IF;

        -- ticket de file d'attente
        v_no := COALESCE((v_cnt ->> v_prefix)::int, 0) + 1;
        v_cnt := jsonb_set(v_cnt, ARRAY[v_prefix], to_jsonb(v_no));
        INSERT INTO queue_tickets (facility_id, queue_date, ticket_no, patient_id, appointment_id, staff_id, priority, triage_level, status,
                                   arrived_at, called_at, call_count, started_at, ended_at, created_by)
        VALUES (pg_temp.fac(), v_day, v_prefix || '-' || lpad(v_no::text, 3, '0'), v_p.id, v_appt, v_doc.id,
                CASE WHEN v_age < 5 OR v_age > 70 THEN 'priority' ELSE 'normal' END::queue_priority, CASE WHEN v_fever THEN 3 ELSE 4 END, 'done',
                v_start - make_interval(mins => pg_temp.rnd(10, 55)), v_start, 1, v_start + INTERVAL '2 minutes', v_end,
                pg_temp.usr('accueil@mahavelogno.mg'))
        RETURNING id INTO v_ticket;

        -- consultation
        INSERT INTO consultations (facility_id, patient_id, staff_id, appointment_id, queue_ticket_id, consultation_type, reason, clinical_exam,
                                   conclusion, status, started_at, closed_at, created_at)
        VALUES (pg_temp.fac(), v_p.id, v_doc.id, v_appt, v_ticket,
                CASE WHEN v_dx IN ('I10', 'E11.9') THEN 'chronic_follow_up' WHEN v_dx = 'Z34.9' THEN 'follow_up' ELSE 'first_visit' END::consultation_type,
                CASE v_dx WHEN 'B50.9' THEN 'Fièvre, frissons et courbatures' WHEN 'J06.9' THEN 'Toux, nez qui coule, mal de gorge'
                          WHEN 'A09' THEN 'Diarrhée et vomissements' WHEN 'K29.7' THEN 'Douleurs à l''estomac, brûlures'
                          WHEN 'N39.0' THEN 'Brûlures en urinant' WHEN 'I10' THEN 'Suivi de l''hypertension' WHEN 'E11.9' THEN 'Suivi du diabète'
                          WHEN 'D50.9' THEN 'Fatigue, pâleur' WHEN 'Z34.9' THEN 'Consultation prénatale' ELSE 'Visite médicale' END,
                CASE WHEN v_fever THEN 'Fébrile. ' ELSE '' END || 'Examen clinique sans signe de gravité.',
                (SELECT label FROM icd10_codes WHERE code = v_dx) || '. Traitement prescrit, conseils donnés.',
                'closed', v_start + INTERVAL '2 minutes', v_end - INTERVAL '2 minutes', v_start)
        RETURNING id INTO v_cons;

        -- paramètres vitaux
        IF v_age < 15 THEN
          v_w := round((3.5 + v_age * 2.6 + random() * 3)::numeric, 1); v_h := round((52 + v_age * 6.3 + random() * 6)::numeric, 1);
          v_sys := NULL; v_dia := NULL;
        ELSE
          v_h := CASE WHEN v_p.sex = 'F' THEN pg_temp.rnd(148, 168) ELSE pg_temp.rnd(158, 182) END;
          v_w := round((v_h - 100 - 12 + random() * 30)::numeric, 1);
          v_sys := CASE WHEN v_dx = 'I10' THEN pg_temp.rnd(138, 172) ELSE pg_temp.rnd(105, 132) END;
          v_dia := CASE WHEN v_dx = 'I10' THEN pg_temp.rnd(86, 104) ELSE pg_temp.rnd(62, 84) END;
        END IF;
        v_temp := CASE WHEN v_fever THEN round((38.1 + random() * 1.7)::numeric, 1) ELSE round((36.4 + random() * 0.7)::numeric, 1) END;
        PERFORM pg_temp.vitals(v_p.id, v_cons, v_start, v_sys, v_dia, pg_temp.rnd(64, 98) + CASE WHEN v_fever THEN 15 ELSE 0 END,
                               v_temp, pg_temp.rnd(95, 100), v_w, v_h);

        INSERT INTO consultation_diagnoses (consultation_id, patient_id, icd10_code, is_primary, certainty, created_at)
        VALUES (v_cons, v_p.id, v_dx, true, 'confirmed', v_start);
        SELECT icd10_code INTO v_chronic FROM medical_history WHERE patient_id = v_p.id AND is_chronic AND icd10_code <> v_dx LIMIT 1;
        IF v_chronic IS NOT NULL AND v_doc.spe IN ('MG', 'CARD') THEN
          INSERT INTO consultation_diagnoses (consultation_id, patient_id, icd10_code, is_primary, certainty, created_at)
          VALUES (v_cons, v_p.id, v_chronic, false, 'confirmed', v_start);
        END IF;

        -- facture (brouillon pendant la consultation)
        INSERT INTO invoices (invoice_no, facility_id, patient_id, patient_insurance_id, created_by, created_at)
        VALUES (next_document_no('FAC'), pg_temp.fac(), v_p.id,
                (SELECT id FROM patient_insurances WHERE patient_id = v_p.id LIMIT 1), pg_temp.usr('caisse@mahavelogno.mg'), v_end)
        RETURNING id INTO v_inv;
        v_act := 'CONS-' || v_doc.spe;
        PERFORM pg_temp.add_line(v_inv, 'consultation', a.name, 1, a.price, a.id, 'consultation', v_cons) FROM medical_acts a WHERE a.code = v_act;

        -- ordonnance + délivrance à la pharmacie de la clinique (85 %)
        v_presc := NULL; v_disp := NULL; v_pos := 0;
        FOR v_rx IN
          SELECT * FROM (VALUES
            ('B50.9', false, 'ALU20',   24, '4 comprimés',   '2 fois par jour',            2, 3,  'Prendre avec un repas'),
            ('B50.9', false, 'PARA500', 18, '2 comprimés',   '3 fois par jour si fièvre',  3, 3,  NULL),
            ('B50.9', true,  'ALU20',    6, '1 comprimé',    '2 fois par jour',            2, 3,  'Avec du lait ou un repas'),
            ('B50.9', true,  'PARA500',  5, '1/2 comprimé',  '3 fois par jour si fièvre',  3, 3,  NULL),
            ('J06.9', false, 'PARA500', 18, '2 comprimés',   '3 fois par jour',            3, 3,  NULL),
            ('J06.9', true,  'PARA500',  5, '1/2 comprimé',  '3 fois par jour si fièvre',  3, 3,  'Écraser dans un peu d''eau'),
            ('A09',   false, 'SRO',      6, '1 sachet',      'après chaque selle liquide', 3, 2,  'Dissoudre dans 1 litre d''eau potable'),
            ('A09',   false, 'PARA500', 12, '2 comprimés',   '3 fois par jour si besoin',  3, 2,  NULL),
            ('A09',   true,  'SRO',      4, '1 sachet',      'après chaque selle liquide', 3, 2,  'Dissoudre dans 1 litre d''eau potable'),
            ('K29.7', false, 'OMEP20',  28, '1 gélule',      '1 fois par jour, à jeun',    1, 28, NULL),
            ('N39.0', false, 'COTRI480',12, '2 comprimés',   '2 fois par jour',            2, 3,  'Boire beaucoup d''eau'),
            ('I10',   false, 'AMLO5',   30, '1 comprimé',    '1 fois par jour',            1, 30, NULL),
            ('E11.9', false, 'METF500', 60, '1 comprimé',    '2 fois par jour',            2, 30, 'Pendant les repas'),
            ('D50.9', false, 'FERFOL',  60, '1 comprimé',    '2 fois par jour',            2, 30, 'À distance du thé et du café'),
            ('D50.9', true,  'FERFOL',  30, '1 comprimé',    '1 fois par jour',            1, 30, NULL),
            ('Z34.9', false, 'FERFOL',  30, '1 comprimé',    '1 fois par jour',            1, 30, 'À distance du thé et du café')
          ) AS x(dx, child, code, qty, dose, freq, tpd, days, instr)
          WHERE x.dx = v_dx AND x.child = (v_age < 12 AND v_dx IN ('B50.9','J06.9','A09','D50.9'))
        LOOP
          IF v_presc IS NULL THEN
            INSERT INTO prescriptions (prescription_no, patient_id, prescriber_id, consultation_id, status, issued_at, valid_until, created_at)
            VALUES (next_document_no('ORD'), v_p.id, v_doc.id, v_cons, 'active', v_end - INTERVAL '3 minutes', (v_end + INTERVAL '3 months')::date, v_end)
            RETURNING id INTO v_presc;
            IF random() < 0.85 THEN
              INSERT INTO dispensations (dispensation_no, facility_id, patient_id, prescription_id, pharmacist_id, status, prepared_at, dispensed_at)
              VALUES (next_document_no('DSP'), pg_temp.fac(), v_p.id, v_presc, pg_temp.stf('RAVELOJAONA'), 'dispensed',
                      v_end + INTERVAL '8 minutes', v_end + INTERVAL '15 minutes')
              RETURNING id INTO v_disp;
            END IF;
          END IF;
          v_pos := v_pos + 1;
          INSERT INTO prescription_lines (prescription_id, drug_id, dose, route, frequency, times_per_day, duration_days, quantity, instructions, position)
          VALUES (v_presc, pg_temp.drg(v_rx.code), v_rx.dose, 'oral', v_rx.freq, v_rx.tpd, v_rx.days, v_rx.qty, v_rx.instr, v_pos)
          RETURNING id INTO v_line;
          IF v_disp IS NOT NULL THEN
            PERFORM pg_temp.g_dispense(v_disp, v_rx.code, v_rx.qty, v_line, v_end + INTERVAL '12 minutes');
          END IF;
        END LOOP;
        IF v_disp IS NOT NULL THEN
          UPDATE prescriptions SET status = 'dispensed' WHERE id = v_presc;
          PERFORM pg_temp.add_line(v_inv, 'drug', dr.name, dl.quantity, dl.unit_price, dr.id, 'dispensation_line', dl.id)
             FROM dispensation_lines dl JOIN drugs dr ON dr.id = dl.drug_id WHERE dl.dispensation_id = v_disp;
        ELSIF v_presc IS NOT NULL AND v_end + INTERVAL '3 months' < now() THEN
          UPDATE prescriptions SET status = 'expired' WHERE id = v_presc;
        END IF;

        -- laboratoire
        v_req := NULL;
        IF v_dx = 'B50.9' OR (v_fever AND random() < 0.4) OR v_dx IN ('E11.9', 'D50.9') OR (v_dx = 'I10' AND random() < 0.3)
           OR (v_dx = 'Z34.9' AND random() < 0.4) THEN
          INSERT INTO lab_requests (request_no, facility_id, patient_id, requested_by, consultation_id, priority, clinical_info, status, requested_at, completed_at)
          VALUES (next_document_no('LAB'), pg_temp.fac(), v_p.id, v_doc.id, v_cons,
                  CASE WHEN v_fever THEN 'urgent' ELSE 'routine' END::order_priority,
                  (SELECT label FROM icd10_codes WHERE code = v_dx), 'validated', v_start + INTERVAL '8 minutes',
                  v_start + CASE WHEN v_fever THEN make_interval(mins => pg_temp.rnd(25, 50)) ELSE make_interval(mins => pg_temp.rnd(90, 240)) END)
          RETURNING id INTO v_req;
          v_ech := v_ech + 1;
          INSERT INTO lab_samples (request_id, barcode, specimen_type, status, collected_at, collected_by, received_at, received_by)
          VALUES (v_req, 'ECH' || to_char(v_day, 'YYMMDD') || lpad(v_ech::text, 5, '0'), 'blood', 'received',
                  v_start + INTERVAL '12 minutes', pg_temp.stf('RAKOTONIRINA'), v_start + INTERVAL '15 minutes', pg_temp.stf('RAKOTONIRINA'))
          RETURNING id INTO v_sample;
          SELECT completed_at INTO v_when FROM lab_requests WHERE id = v_req;

          IF v_fever THEN
            INSERT INTO lab_request_items (request_id, test_id, status, price) SELECT v_req, id, 'validated', price FROM lab_tests WHERE code = 'TDR';
            PERFORM pg_temp.g_result(v_req, 'TDR', 'TDR', NULL, CASE WHEN v_dx = 'B50.9' THEN 'Positif' ELSE 'Négatif' END, v_sample, v_when);
          END IF;
          IF v_dx = 'E11.9' THEN
            INSERT INTO lab_request_items (request_id, test_id, status, price) SELECT v_req, id, 'validated', price FROM lab_tests WHERE code = 'GLY';
            PERFORM pg_temp.g_result(v_req, 'GLY', 'GLY', round((1.15 + random() * 1.6)::numeric, 2), NULL, v_sample, v_when);
          END IF;
          IF v_dx = 'I10' THEN
            INSERT INTO lab_request_items (request_id, test_id, status, price) SELECT v_req, id, 'validated', price FROM lab_tests WHERE code = 'CREAT';
            PERFORM pg_temp.g_result(v_req, 'CREAT', 'CREAT', round((6 + random() * 8)::numeric, 1), NULL, v_sample, v_when);
          END IF;
          IF v_dx IN ('D50.9', 'Z34.9') THEN
            INSERT INTO lab_request_items (request_id, test_id, status, price) SELECT v_req, id, 'validated', price FROM lab_tests WHERE code = 'NFS';
            PERFORM pg_temp.g_result(v_req, 'NFS', 'NFS-HB', CASE WHEN v_dx = 'D50.9' THEN round((7.8 + random() * 3)::numeric, 1) ELSE round((11.2 + random() * 2.5)::numeric, 1) END, NULL, v_sample, v_when);
            PERFORM pg_temp.g_result(v_req, 'NFS', 'NFS-GB', round((4.5 + random() * 5)::numeric, 1), NULL, v_sample, v_when);
            PERFORM pg_temp.g_result(v_req, 'NFS', 'NFS-PLQ', pg_temp.rnd(170, 380), NULL, v_sample, v_when);
          END IF;
          PERFORM pg_temp.add_line(v_inv, 'lab_test', t.name, 1, it.price, t.id, 'lab_request_item', it.id)
             FROM lab_request_items it JOIN lab_tests t ON t.id = it.test_id WHERE it.request_id = v_req;
        END IF;

        -- imagerie
        IF (v_dx = 'I10' AND v_doc.spe = 'CARD' AND random() < 0.3) OR (v_dx = 'Z34.9' AND random() < 0.35) OR (v_dx = 'K29.7' AND random() < 0.2) THEN
          INSERT INTO imaging_requests (request_no, facility_id, patient_id, requested_by, consultation_id, exam_id, priority, clinical_info, price,
                                        status, requested_at, scheduled_at, performed_at)
          SELECT next_document_no('IMG'), pg_temp.fac(), v_p.id, v_doc.id, v_cons, e.id, 'routine', (SELECT label FROM icd10_codes WHERE code = v_dx),
                 e.price, 'reported', v_start + INTERVAL '10 minutes', v_start + INTERVAL '40 minutes', v_start + INTERVAL '45 minutes'
            FROM imaging_exams e WHERE e.code = CASE v_dx WHEN 'I10' THEN 'ECG' WHEN 'Z34.9' THEN 'ECHO-OBS' ELSE 'ECHO-ABD' END
          RETURNING id INTO v_img;
          INSERT INTO imaging_reports (request_id, patient_id, technique, findings, conclusion, reported_by, reported_at, is_final, finalized_at)
          VALUES (v_img, v_p.id,
                  CASE v_dx WHEN 'I10' THEN 'ECG 12 dérivations au repos.' WHEN 'Z34.9' THEN 'Échographie par voie abdominale.' ELSE 'Échographie abdominale, patient à jeun.' END,
                  CASE v_dx WHEN 'I10' THEN 'Rythme sinusal régulier, axe normal, pas de trouble de la repolarisation.'
                            WHEN 'Z34.9' THEN 'Grossesse monofœtale évolutive, biométrie en accord avec le terme, liquide amniotique normal.'
                            ELSE 'Foie, vésicule, pancréas, reins et rate sans anomalie.' END,
                  CASE v_dx WHEN 'I10' THEN 'ECG normal.' WHEN 'Z34.9' THEN 'Échographie obstétricale normale.' ELSE 'Échographie abdominale normale.' END,
                  CASE v_dx WHEN 'Z34.9' THEN pg_temp.stf('RASOLOFO') ELSE pg_temp.stf('ANDRIANJAFY') END,
                  v_start + INTERVAL '1 hour', true, v_start + INTERVAL '1 hour');
          PERFORM pg_temp.add_line(v_inv, 'imaging', e.name, 1, r2.price, e.id, 'imaging_request', r2.id)
             FROM imaging_requests r2 JOIN imaging_exams e ON e.id = r2.exam_id WHERE r2.id = v_img;
        END IF;

        -- certificat (arrêt de travail ou aptitude)
        IF v_dx = 'Z00.0' OR (v_age >= 18 AND v_dx IN ('B50.9', 'A09') AND random() < 0.25) THEN
          INSERT INTO medical_certificates (certificate_no, patient_id, consultation_id, issued_by, certificate_type, content, rest_days, valid_from, valid_to, issued_at)
          VALUES (next_document_no('CER'), v_p.id, v_cons, v_doc.id,
                  CASE WHEN v_dx = 'Z00.0' THEN 'fitness' ELSE 'sick_leave' END::certificate_type,
                  CASE WHEN v_dx = 'Z00.0' THEN 'Je soussigné certifie avoir examiné ce jour la personne susnommée et n''avoir constaté aucune contre-indication apparente à l''exercice de son activité.'
                       ELSE 'Je soussigné certifie que l''état de santé de la personne susnommée nécessite un arrêt de travail.' END,
                  CASE WHEN v_dx = 'Z00.0' THEN NULL ELSE pg_temp.rnd(2, 3) END, v_day, CASE WHEN v_dx = 'Z00.0' THEN NULL ELSE v_day + 2 END, v_end);
          PERFORM pg_temp.add_line(v_inv, 'act', a.name, 1, a.price, a.id, 'medical_certificate', c.id)
             FROM medical_certificates c, medical_acts a WHERE c.consultation_id = v_cons AND a.code = 'CERT';
        END IF;

        -- émission et paiement
        PERFORM pg_temp.issue_invoice(v_inv, CASE WHEN v_p.insured IS NOT NULL THEN v_p.coverage ELSE 0 END, v_end + INTERVAL '20 minutes');
        SELECT patient_share INTO v_due FROM invoices WHERE id = v_inv;
        v_phone := COALESCE(v_p.phone, v_p.guardian_phone);
        r := random();
        v_method := CASE WHEN r < 0.52 OR v_phone IS NULL THEN 'cash' WHEN r < 0.78 THEN 'mvola' WHEN r < 0.91 THEN 'orange_money' ELSE 'airtel_money' END;
        r := random();
        IF v_due > 0 AND r < 0.96 THEN
          v_paid := CASE WHEN r < 0.90 THEN v_due ELSE round(v_due * (0.3 + random() * 0.4) / 500) * 500 END;
          IF v_paid > 0 THEN
            PERFORM pg_temp.pay(v_inv, v_method, v_paid, v_end + INTERVAL '25 minutes',
                                CASE WHEN v_method <> 'cash' THEN v_phone END,
                                CASE v_method WHEN 'cash' THEN NULL WHEN 'mvola' THEN pg_temp.digits(10)
                                              ELSE 'MP' || to_char(v_end, 'YYMMDD.HH24MI') || '.' || pg_temp.digits(6) END);
          END IF;
          -- solde réglé quelques jours plus tard
          IF v_paid < v_due AND d > 6 THEN
            PERFORM pg_temp.pay(v_inv, 'cash', v_due - v_paid, pg_temp.at(-d + pg_temp.rnd(2, 6), TIME '10:00' + make_interval(mins => pg_temp.rnd(0, 300))));
          END IF;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 13.4 Dépenses courantes
-- ---------------------------------------------------------------------
INSERT INTO expenses (facility_id, category, amount, expense_date, description, payment_method, recorded_by)
SELECT pg_temp.fac(), x.cat::expense_category, x.amount + pg_temp.rnd(0, 20) * 10000, x.dt, x.descr, x.pm::payment_method, pg_temp.usr('finance@mahavelogno.mg')
FROM (
  SELECT 'salaries' AS cat, 9600000 AS amount, (date_trunc('month', m) + INTERVAL '1 month - 1 day')::date AS dt,
         'Salaires du personnel — ' || to_char(m, 'MM/YYYY') AS descr, 'bank_transfer' AS pm
    FROM generate_series(date_trunc('month', CURRENT_DATE - 90), date_trunc('month', CURRENT_DATE) - INTERVAL '1 month', INTERVAL '1 month') m
  UNION ALL
  SELECT 'utilities', 780000, (date_trunc('month', m) + INTERVAL '9 days')::date, 'Électricité et eau (JIRAMA) — ' || to_char(m, 'MM/YYYY'), 'bank_transfer'
    FROM generate_series(date_trunc('month', CURRENT_DATE - 90), date_trunc('month', CURRENT_DATE), INTERVAL '1 month') m
  UNION ALL
  SELECT 'utilities', 350000, (date_trunc('month', m) + INTERVAL '4 days')::date, 'Internet et téléphonie — ' || to_char(m, 'MM/YYYY'), 'mvola'
    FROM generate_series(date_trunc('month', CURRENT_DATE - 90), date_trunc('month', CURRENT_DATE), INTERVAL '1 month') m
  UNION ALL
  SELECT 'consumables', 180000, (CURRENT_DATE - w * 7)::date, 'Consommables : gants, compresses, seringues, alcool', 'cash'
    FROM generate_series(1, 12) w
  UNION ALL
  SELECT 'taxes', 650000, (date_trunc('month', m) + INTERVAL '14 days')::date, 'Impôts et cotisations sociales (CNaPS) — ' || to_char(m, 'MM/YYYY'), 'bank_transfer'
    FROM generate_series(date_trunc('month', CURRENT_DATE - 90), date_trunc('month', CURRENT_DATE) - INTERVAL '1 month', INTERVAL '1 month') m
) x
WHERE x.dt BETWEEN CURRENT_DATE - 90 AND CURRENT_DATE;

-- ---------------------------------------------------------------------
-- 13.5 Clôture des caisses passées et renumérotation chronologique
-- ---------------------------------------------------------------------
UPDATE cash_sessions cs
   SET expected_cash = cs.opening_float + COALESCE((SELECT sum(p.amount) FROM payments p
                                                    WHERE p.cash_session_id = cs.id AND p.method = 'cash' AND p.status = 'succeeded'), 0)
 WHERE cs.status = 'validated';
UPDATE cash_sessions SET declared_cash = expected_cash WHERE status = 'validated';
UPDATE cash_sessions SET declared_cash = expected_cash + x.diff, closing_notes = x.note
  FROM (SELECT id, (ARRAY[-500, -1000, 200, -2000])[row_number() OVER (ORDER BY opened_at)] AS diff,
               (ARRAY['Erreur de rendu de monnaie', 'Billet de 1 000 Ar manquant', 'Excédent non justifié', 'Erreur de rendu de monnaie'])[row_number() OVER (ORDER BY opened_at)] AS note
          FROM (SELECT id, opened_at FROM cash_sessions WHERE status = 'validated' ORDER BY random() LIMIT 4) s) x
 WHERE cash_sessions.id = x.id;

-- Numéros de documents dans l'ordre chronologique (comme en production)
CREATE FUNCTION pg_temp.renumber(p_table TEXT, p_col TEXT, p_prefix TEXT, p_date TEXT, p_fac UUID DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('UPDATE %1$I SET %2$I = ''X'' || left(replace(id::text, ''-'', ''''), 19) WHERE %2$I IS NOT NULL', p_table, p_col);
  EXECUTE format($q$
    UPDATE %1$I t SET %2$I = x.no
      FROM (SELECT id, %3$L || '-' || EXTRACT(YEAR FROM %4$I AT TIME ZONE 'Indian/Antananarivo')::int || '-' ||
                   lpad(row_number() OVER (PARTITION BY EXTRACT(YEAR FROM %4$I AT TIME ZONE 'Indian/Antananarivo') ORDER BY %4$I, id)::text, 6, '0') AS no
              FROM %1$I WHERE %2$I IS NOT NULL) x
     WHERE t.id = x.id$q$, p_table, p_col, p_prefix, p_date);
  DELETE FROM document_counters WHERE doc_type = p_prefix;
  EXECUTE format($q$
    INSERT INTO document_counters (doc_type, facility_id, year, last_value)
    SELECT %1$L, %2$L::uuid, split_part(%3$I, '-', 2)::smallint, max(split_part(%3$I, '-', 3)::int)
      FROM %4$I WHERE %3$I IS NOT NULL GROUP BY 3$q$,
    p_prefix, COALESCE(p_fac, '00000000-0000-0000-0000-000000000000'), p_col, p_table);
END $$;

SELECT pg_temp.renumber('patients',             'patient_no',      'PAT', 'created_at');
SELECT pg_temp.renumber('invoices',             'invoice_no',      'FAC', 'created_at');
SELECT pg_temp.renumber('payments',             'receipt_no',      'REC', 'paid_at');
SELECT pg_temp.renumber('prescriptions',        'prescription_no', 'ORD', 'issued_at');
SELECT pg_temp.renumber('dispensations',        'dispensation_no', 'DSP', 'prepared_at');
SELECT pg_temp.renumber('lab_requests',         'request_no',      'LAB', 'requested_at');
SELECT pg_temp.renumber('imaging_requests',     'request_no',      'IMG', 'requested_at');
SELECT pg_temp.renumber('stays',                'stay_no',         'HOS', 'requested_at');
SELECT pg_temp.renumber('medical_certificates', 'certificate_no',  'CER', 'issued_at');
UPDATE purchase_orders SET created_at = ordered_at WHERE ordered_at IS NOT NULL;
SELECT pg_temp.renumber('purchase_orders',      'order_no',        'CMD', 'created_at', pg_temp.fac());

-- Lot à date courte reçu récemment (alerte « péremption proche »)
WITH b AS (
  INSERT INTO stock_batches (facility_id, drug_id, batch_no, expiry_date, unit_cost, supplier_id, received_at)
  VALUES (pg_temp.fac(), pg_temp.drg('IBU400'), 'IBU-2024-198', CURRENT_DATE + 40, 60, (SELECT id FROM suppliers WHERE code = 'FANASITRANA'), pg_temp.at(-5, '10:30'))
  RETURNING id
)
INSERT INTO stock_movements (batch_id, movement_type, quantity, reason, performed_by, performed_at)
SELECT id, 'receipt', 80, 'Lot à date courte, prix remisé', pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.at(-5, '10:30') FROM b;


-- (suite de la même transaction)

-- Délai habituel de livraison des fournisseurs
UPDATE suppliers SET lead_time_days = 3 WHERE code = 'FANASITRANA';
UPDATE suppliers SET lead_time_days = 10 WHERE code = 'MEDIKA';

-- Commandes fournisseurs en cours (après la renumérotation : elles suivent la dernière commande)
DO $$
DECLARE v_sent UUID; v_part UUID; v_draft UUID; v_line UUID; v_batch UUID;
BEGIN
  -- Envoyée, en attente de livraison
  INSERT INTO purchase_orders (order_no, facility_id, supplier_id, status, ordered_at, expected_at, created_by, approved_by, approved_at, supplier_reference, notes, created_at)
  VALUES (next_document_no('CMD', pg_temp.fac()), pg_temp.fac(), (SELECT id FROM suppliers WHERE code = 'MEDIKA'), 'sent', now() - interval '3 days', CURRENT_DATE + 7,
          pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.usr('finance@mahavelogno.mg'), now() - interval '3 days', 'PRO-MDK-2026-118',
          'Réassort ceftriaxone (sous le seuil) et antibiotiques', now() - interval '3 days')
  RETURNING id INTO v_sent;
  INSERT INTO purchase_order_lines (purchase_order_id, drug_id, qty_ordered, unit_cost) VALUES
    (v_sent, pg_temp.drg('CEFT1G'), 150, 2900), (v_sent, pg_temp.drg('AMOX500'), 2000, 180), (v_sent, pg_temp.drg('COTRI480'), 1000, 60);

  -- Reçue en partie : 1 000 metformine livrées sur 3 000
  INSERT INTO purchase_orders (order_no, facility_id, supplier_id, status, ordered_at, expected_at, created_by, approved_by, approved_at, created_at)
  VALUES (next_document_no('CMD', pg_temp.fac()), pg_temp.fac(), (SELECT id FROM suppliers WHERE code = 'FANASITRANA'), 'partially_received', now() - interval '6 days', CURRENT_DATE - 3,
          pg_temp.usr('pharmacie@mahavelogno.mg'), pg_temp.usr('finance@mahavelogno.mg'), now() - interval '6 days', now() - interval '6 days')
  RETURNING id INTO v_part;
  INSERT INTO purchase_order_lines (purchase_order_id, drug_id, qty_ordered, qty_received, unit_cost) VALUES (v_part, pg_temp.drg('METF500'), 3000, 1000, 90)
  RETURNING id INTO v_line;
  INSERT INTO purchase_order_lines (purchase_order_id, drug_id, qty_ordered, unit_cost) VALUES (v_part, pg_temp.drg('PARA500'), 5000, 60);
  INSERT INTO stock_batches (facility_id, drug_id, batch_no, expiry_date, unit_cost, supplier_id, po_line_id, received_at)
  VALUES (pg_temp.fac(), pg_temp.drg('METF500'), 'MET-2026-118', CURRENT_DATE + 700, 90, (SELECT id FROM suppliers WHERE code = 'FANASITRANA'), v_line, now() - interval '3 days')
  RETURNING id INTO v_batch;
  INSERT INTO stock_movements (batch_id, movement_type, quantity, reference_type, reference_id, reason, performed_by, performed_at)
  VALUES (v_batch, 'receipt', 1000, 'purchase_order_line', v_line, 'BL FAN-55120 (livraison partielle)', pg_temp.usr('pharmacie@mahavelogno.mg'), now() - interval '3 days');

  -- Brouillon préparé ce matin
  INSERT INTO purchase_orders (order_no, facility_id, supplier_id, status, created_by, notes, created_at)
  VALUES (next_document_no('CMD', pg_temp.fac()), pg_temp.fac(), (SELECT id FROM suppliers WHERE code = 'FANASITRANA'), 'draft', pg_temp.usr('pharmacie@mahavelogno.mg'),
          'À compléter après l''inventaire', now() - interval '2 hours')
  RETURNING id INTO v_draft;
  INSERT INTO purchase_order_lines (purchase_order_id, drug_id, qty_ordered, unit_cost) VALUES (v_draft, pg_temp.drg('AMLO5'), 600, 150);

  UPDATE purchase_orders po SET total_amount = (SELECT sum(qty_ordered * unit_cost) FROM purchase_order_lines l WHERE l.purchase_order_id = po.id)
   WHERE po.id IN (v_sent, v_part, v_draft);
END $$;

-- Nombre de SMS facturés des messages de la démo
UPDATE notifications SET segments = CASE WHEN length(body) <= 160 THEN 1 ELSE ceil(length(body) / 153.0)::int END
 WHERE channel = 'sms' AND status IN ('sent', 'delivered') AND segments IS NULL;

-- =====================================================================
-- Mot de passe par défaut de tous les comptes : Clinique2026Demo
-- (empreinte argon2id, comme celle produite par l'application)
-- =====================================================================
UPDATE users SET password_hash = '$argon2id$v=19$m=65536,t=3,p=4$9Rs9lFBMBt/aNZ5c/sLx7Q$xR/UhiCTjltCns7wUXB7hl5uQLMKS6PZxQoWf+yyqsQ',
       must_change_password = false, failed_login_count = 0, locked_until = NULL;

COMMIT;

-- Récapitulatif
SELECT 'Patients' AS donnees, count(*)::text AS valeur FROM patients
UNION ALL SELECT 'Consultations (90 jours)', count(*)::text FROM consultations
UNION ALL SELECT 'Rendez-vous', count(*)::text FROM appointments
UNION ALL SELECT 'Ordonnances', count(*)::text FROM prescriptions
UNION ALL SELECT 'Analyses de laboratoire', count(*)::text FROM lab_results
UNION ALL SELECT 'Factures', count(*)::text FROM invoices
UNION ALL SELECT 'Encaissements (Ar)', to_char(sum(amount), 'FM999G999G999') FROM payments WHERE status = 'succeeded'
UNION ALL SELECT 'Commandes fournisseurs', count(*)::text FROM purchase_orders
UNION ALL SELECT 'Séjours d''hospitalisation', count(*)::text FROM stays
UNION ALL SELECT 'Patients hospitalisés aujourd''hui', count(*)::text FROM stays WHERE status = 'admitted';
