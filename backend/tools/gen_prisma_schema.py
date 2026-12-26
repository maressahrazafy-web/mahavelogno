"""Génère prisma/schema.prisma à partir de la structure réelle de la base PostgreSQL.

Équivalent de `prisma db pull`, avec des noms propres côté TypeScript :
modèles en PascalCase au singulier (@@map vers la table), champs en camelCase
(@map vers la colonne), relations nommées d'après la clé étrangère.
Usage : python gen_prisma_schema.py <dossier_meta> <schema.prisma>
"""
import csv, re, sys, collections

META, OUT = sys.argv[1], sys.argv[2]
rows = lambda f: list(csv.reader(open(f"{META}/{f}", encoding="utf-8"), delimiter="\t"))

MODEL = {
 "facilities": "Facility", "departments": "Department", "specialties": "Specialty", "users": "User", "roles": "Role",
 "permissions": "Permission", "role_permissions": "RolePermission", "user_roles": "UserRole", "user_sessions": "UserSession", "user_recovery_codes": "UserRecoveryCode",
 "staff": "Staff", "settings": "Setting", "audit_logs": "AuditLog", "audit_seals": "AuditSeal", "document_counters": "DocumentCounter",
 "icd10_codes": "Icd10Code", "insurers": "Insurer", "patients": "Patient", "patient_insurances": "PatientInsurance",
 "patient_contacts": "PatientContact", "patient_consents": "PatientConsent", "medical_records": "MedicalRecord",
 "allergies": "Allergy", "medical_history": "MedicalHistory", "vitals": "Vital",
 "staff_schedules": "StaffSchedule", "staff_absences": "StaffAbsence", "appointments": "Appointment",
 "appointment_waitlist": "AppointmentWaitlist", "queue_tickets": "QueueTicket",
 "medical_acts": "MedicalAct", "drugs": "Drug", "drug_interactions": "DrugInteraction", "lab_tests": "LabTest",
 "lab_reference_ranges": "LabReferenceRange", "imaging_exams": "ImagingExam",
 "consultations": "Consultation", "consultation_addenda": "ConsultationAddendum", "consultation_diagnoses": "ConsultationDiagnosis",
 "prescriptions": "Prescription", "prescription_lines": "PrescriptionLine", "medical_certificates": "MedicalCertificate",
 "lab_requests": "LabRequest", "lab_request_items": "LabRequestItem", "lab_samples": "LabSample", "lab_results": "LabResult",
 "imaging_requests": "ImagingRequest", "imaging_reports": "ImagingReport",
 "suppliers": "Supplier", "purchase_orders": "PurchaseOrder", "purchase_order_lines": "PurchaseOrderLine",
 "stock_batches": "StockBatch", "stock_movements": "StockMovement", "stock_reservations": "StockReservation",
 "inventories": "Inventory", "inventory_lines": "InventoryLine", "dispensations": "Dispensation", "dispensation_lines": "DispensationLine",
 "rooms": "Room", "beds": "Bed", "stays": "Stay", "bed_assignments": "BedAssignment", "stay_companions": "StayCompanion",
 "care_plan_items": "CarePlanItem", "medication_administrations": "MedicationAdministration", "nursing_acts": "NursingAct",
 "nursing_notes": "NursingNote", "invoices": "Invoice", "invoice_lines": "InvoiceLine", "cash_sessions": "CashSession",
 "payments": "Payment", "refunds": "Refund", "expenses": "Expense", "documents": "Document",
 "notification_templates": "NotificationTemplate", "notifications": "Notification", "push_subscriptions": "PushSubscription",
}
# Pluriel lisible pour les relations inverses (ex. patient.appointments)
PLURAL = {
 "Staff": "staff", "MedicalHistory": "medicalHistory", "AppointmentWaitlist": "waitlistEntries", "Inventory": "inventories",
 "Allergy": "allergies", "Specialty": "specialties", "Facility": "facilities", "ConsultationAddendum": "addenda",
 "ConsultationDiagnosis": "diagnoses", "LabReferenceRange": "referenceRanges", "StockBatch": "stockBatches",
 "PushSubscription": "pushSubscriptions", "Vital": "vitals", "Stay": "stays",
}

def camel(s):
    p = s.split("_")
    return p[0] + "".join(x[:1].upper() + x[1:] for x in p[1:])
def pascal(s):
    return "".join(x[:1].upper() + x[1:] for x in s.split("_"))
def lc_first(s):
    return s[:1].lower() + s[1:]
def plural(model):
    if model in PLURAL: return PLURAL[model]
    m = lc_first(model)
    if m.endswith("y") and not m.endswith("ey"): return m[:-1] + "ies"
    if m.endswith(("s", "x", "ch", "sh")): return m + "es"
    return m + "s"

# --- énumérations ------------------------------------------------------
enums = collections.OrderedDict()
for t, v in rows("meta_enums.tsv"):
    enums.setdefault(t, []).append(v)
ENUM_NAME = {t: pascal(t) for t in enums}
def enum_ident(v):
    if re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", v): return v
    return v.replace("+", "_pos").replace("-", "_neg").replace(" ", "_")

# --- colonnes ----------------------------------------------------------
cols = collections.OrderedDict()
for (tbl, col, fmt, typname, typtype, notnull, default, identity, generated, num, elem) in rows("meta_cols.tsv"):
    cols.setdefault(tbl, []).append(dict(tbl=tbl, col=col, fmt=fmt, typ=typname, typtype=typtype, notnull=notnull == "t",
                                         default=default, identity=identity, generated=generated, elem=elem))

pks, uniques, fks = collections.defaultdict(list), collections.defaultdict(list), collections.defaultdict(list)
for tbl, name, ctype, cols_, ftbl, deltype in rows("meta_cons.tsv"):
    cl = cols_.split(",")
    if ctype == "p": pks[tbl] = cl
    elif ctype == "u": uniques[tbl].append(cl)
    else: fks[tbl].append(dict(col=cl[0], ref=ftbl, ondelete=deltype, name=name))

def scalar(c):
    f, t = c["fmt"], c["typ"]
    m = re.match(r"character varying\((\d+)\)", f)
    if m: return "String", f"@db.VarChar({m.group(1)})"
    m = re.match(r"numeric\((\d+),(\d+)\)", f)
    if m: return "Decimal", f"@db.Decimal({m.group(1)}, {m.group(2)})"
    m = re.match(r"character\((\d+)\)", f)
    if m: return "String", f"@db.Char({m.group(1)})"
    return {
        "uuid": ("String", "@db.Uuid"), "text": ("String", None), "citext": ("String", "@db.Citext"),
        "boolean": ("Boolean", None), "smallint": ("Int", "@db.SmallInt"), "integer": ("Int", None), "bigint": ("BigInt", None),
        "timestamp with time zone": ("DateTime", "@db.Timestamptz(6)"), "date": ("DateTime", "@db.Date"),
        "time without time zone": ("DateTime", "@db.Time(6)"), "inet": ("String", "@db.Inet"), "jsonb": ("Json", None),
        "bytea": ("Bytes", None), "text[]": ("String[]", None),
    }.get(f, (None, None))

def default_attr(c, ptype):
    d = c["default"]
    if c["identity"]: return "@default(autoincrement())"
    if not d: return None
    if d == "gen_random_uuid()": return '@default(dbgenerated("gen_random_uuid()"))'
    if d == "now()": return "@default(now())"
    if d in ("true", "false"): return f"@default({d})"
    if re.fullmatch(r"-?\d+(\.\d+)?", d): return f"@default({d})"
    m = re.fullmatch(r"'(.*)'::([\w ]+)", d)
    if m and c["typtype"] == "e": return f"@default({enum_ident(m.group(1))})"
    if m and ptype == "String" and m.group(2) in ("character varying", "text", "bpchar"): return f'@default("{m.group(1)}")'
    return '@default(dbgenerated("' + d.replace("\\", "\\\\").replace('"', '\\"') + '"))'

# --- relations ---------------------------------------------------------
single_unique = {(t, u[0]) for t, us in uniques.items() for u in us if len(u) == 1}
rel_fields = collections.defaultdict(list)   # tbl -> lignes de relation
used = collections.defaultdict(set)
for t in cols:
    for c in cols[t]: used[t].add(camel(c["col"]))

for t, fl in fks.items():
    for fk in fl:
        c, r = fk["col"], fk["ref"]
        relname = f"{t}_{c}"
        # côté enfant
        base = (c[:-3] if c.endswith("_id") else c[:-5] if c.endswith("_code")
                else c + ("_user" if r == "users" else "_staff" if r == "staff" else "_" + MODEL[r].lower()))
        fname = camel(base)
        if fname in used[t]: fname += "Rel"
        used[t].add(fname)
        col = next(x for x in cols[t] if x["col"] == c)
        opt = "" if col["notnull"] else "?"
        ondel = {"c": "Cascade", "n": "SetNull", "r": "Restrict"}.get(fk["ondelete"], "NoAction")
        rel_fields[t].append(f'  {fname} {MODEL[r]}{opt} @relation("{relname}", fields: [{camel(c)}], references: [{camel(pks[r][0])}], onDelete: {ondel}, onUpdate: NoAction)')
        # côté parent (relation inverse)
        n_same = sum(1 for x in fl if x["ref"] == r)
        is_one = (t, c) in single_unique
        back = lc_first(MODEL[t]) if is_one else plural(MODEL[t])
        if n_same > 1 or r == t:
            back = back + "As" + pascal(base)
        if back in used[r]: back += "Rel"
        used[r].add(back)
        rel_fields[r].append(f'  {back} {MODEL[t]}{"?" if is_one else "[]"} @relation("{relname}")')

# --- écriture ----------------------------------------------------------
out = ["""// =====================================================================
// Schéma Prisma — Centre Médical Mahavelogno
// GÉNÉRÉ depuis la base PostgreSQL (tools/gen_prisma_schema.py).
// La structure de la base est définie par schema_mahavelogno.sql :
// ne pas utiliser `prisma migrate` ni `prisma db pull` sur ce projet.
// =====================================================================

generator client {
  provider     = "prisma-client"
  output       = "../src/generated/prisma"
  moduleFormat = "esm"
}

datasource db {
  provider = "postgresql"
}
"""]
for t, vals in enums.items():
    out.append(f"enum {ENUM_NAME[t]} {{")
    for v in vals:
        ident = enum_ident(v)
        out.append(f"  {ident}" + (f' @map("{v}")' if ident != v else ""))
    out.append(f'\n  @@map("{t}")\n}}\n')

for t, cl in cols.items():
    out.append(f"model {MODEL[t]} {{")
    for c in cl:
        if c["typtype"] == "e":
            ptype, native = ENUM_NAME[c["typ"]], None
        else:
            ptype, native = scalar(c)
        assert ptype, (t, c["col"], c["fmt"])
        is_list = ptype.endswith("[]")
        opt = "" if (c["notnull"] or is_list) else "?"
        attrs = []
        if pks[t] == [c["col"]]: attrs.append("@id")
        if (t, c["col"]) in single_unique: attrs.append("@unique")
        da = default_attr(c, ptype)
        if da: attrs.append(da)
        if native: attrs.append(native)
        fname = camel(c["col"])
        if fname != c["col"]: attrs.append(f'@map("{c["col"]}")')
        comment = "  // colonne calculée par la base (lecture seule)" if c["generated"] else ""
        out.append(f"  {fname} {ptype}{opt} {' '.join(attrs)}".rstrip() + comment)
    if rel_fields[t]:
        out.append("")
        out += rel_fields[t]
    extra = []
    if len(pks[t]) > 1: extra.append(f"  @@id([{', '.join(camel(x) for x in pks[t])}])")
    for u in uniques[t]:
        if len(u) > 1: extra.append(f"  @@unique([{', '.join(camel(x) for x in u)}])")
    extra.append(f'  @@map("{t}")')
    out.append("")
    out += extra
    out.append("}\n")

open(OUT, "w", encoding="utf-8").write("\n".join(out))
print(f"{len(cols)} modèles, {len(enums)} énumérations, {sum(len(v) for v in fks.values())} relations")
