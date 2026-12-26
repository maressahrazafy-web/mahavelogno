import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionCache } from '../auth/session-cache.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { SETTINGS } from './settings-registry.js';
import type {
  ActDto, AddBedDto, CatalogPriceDto, CatalogQueryDto, CreateActDto, CreateDrugDto, CreateInsurerDto, CreateRoleDto, CreateRoomDto, DrugDto,
  InsurerDto, RoomDto, SetPermissionsDto,
} from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
/** Permissions que le rôle administrateur ne peut pas perdre (sinon plus personne ne pourrait administrer). */
const ADMIN_KEEP = ['admin:users', 'admin:roles', 'audit:read'];
const CODE_TAKEN = (what: string, code: string) => new ConflictException(`${what} « ${code} » existe déjà`);

/** Rôles et permissions, réglages, référentiels (tarifs, médicaments, assurances, chambres). */
@Injectable()
export class AdminConfigService {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------
  // Rôles et permissions
  // ------------------------------------------------------------------
  async roles() {
    const rows = await this.prisma.role.findMany({
      include: { rolePermissions: { include: { permission: true } }, userRoles: { where: { user: { status: 'active', deletedAt: null } }, select: { id: true } } },
      orderBy: { code: 'asc' },
    });
    return rows.map((r) => ({
      code: r.code, name: r.name, description: r.description, isSystem: r.isSystem, requiresMfa: r.requiresMfa, activeUsers: r.userRoles.length,
      permissions: r.rolePermissions.map((p) => p.permission.code).sort(),
    }));
  }

  async permissions() {
    const rows = await this.prisma.permission.findMany({ orderBy: [{ module: 'asc' }, { code: 'asc' }] });
    const groups = new Map<string, { code: string; description: string | null }[]>();
    for (const p of rows) groups.set(p.module, [...(groups.get(p.module) ?? []), { code: p.code, description: p.description }]);
    return [...groups.entries()].map(([module, permissions]) => ({ module, permissions }));
  }

  /** Remplace les permissions d'un rôle ; les utilisateurs concernés doivent se reconnecter. */
  async setPermissions(code: string, dto: SetPermissionsDto) {
    const role = await this.prisma.role.findUnique({ where: { code } });
    if (!role) throw new NotFoundException(`Rôle « ${code} » introuvable`);
    if (code === 'SYSADMIN') {
      const lost = ADMIN_KEEP.filter((p) => !dto.permissions.includes(p));
      if (lost.length) throw new ForbiddenException(`Le rôle administrateur doit garder : ${lost.join(', ')}`);
    }
    const perms = await this.permissionIds(dto.permissions);
    await this.prisma.withAudit(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: perms.map((p) => p.id) } } });
      const current = (await tx.rolePermission.findMany({ where: { roleId: role.id } })).map((p) => p.permissionId);
      const add = perms.filter((p) => !current.includes(p.id));
      if (add.length) await tx.rolePermission.createMany({ data: add.map((p) => ({ roleId: role.id, permissionId: p.id })) });
      await tx.userSession.updateMany({ where: { revokedAt: null, user: { userRolesAsUser: { some: { roleId: role.id } } } }, data: { revokedAt: new Date() } });
    });
    SessionCache.clear();
    return (await this.roles()).find((r) => r.code === code);
  }

  async createRole(dto: CreateRoleDto) {
    if (await this.prisma.role.findUnique({ where: { code: dto.code } })) throw CODE_TAKEN('Le rôle', dto.code);
    const perms = await this.permissionIds(dto.permissions);
    await this.prisma.withAudit(async (tx) => {
      const r = await tx.role.create({ data: { code: dto.code, name: dto.name, description: dto.description ?? null, isSystem: false } });
      if (perms.length) await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: r.id, permissionId: p.id })) });
    });
    return (await this.roles()).find((r) => r.code === dto.code);
  }

  async deleteRole(code: string) {
    const r = await this.prisma.role.findUnique({ where: { code }, include: { userRoles: { select: { id: true } } } });
    if (!r) throw new NotFoundException(`Rôle « ${code} » introuvable`);
    if (r.isSystem) throw new ForbiddenException('Un rôle prévu par le système ne peut pas être supprimé');
    if (r.userRoles.length) throw new ConflictException(`Ce rôle est attribué à ${r.userRoles.length} compte(s) : retirez-le d'abord`);
    await this.prisma.withAudit(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: r.id } });
      await tx.role.delete({ where: { id: r.id } });
    });
    return { code, deleted: true };
  }

  private async permissionIds(codes: string[]) {
    const uniq = [...new Set(codes)];
    const perms = await this.prisma.permission.findMany({ where: { code: { in: uniq } } });
    const unknown = uniq.filter((c) => !perms.some((p) => p.code === c));
    if (unknown.length) throw new BadRequestException(`Permission inconnue : ${unknown.join(', ')} (voir GET /admin/permissions)`);
    return perms;
  }

  // ------------------------------------------------------------------
  // Réglages
  // ------------------------------------------------------------------
  async settings() {
    const rows = await this.prisma.setting.findMany({ where: { facilityId: null }, include: { updatedByUser: true } });
    return Object.entries(SETTINGS).map(([key, def]) => {
      const r = rows.find((x) => x.key === key);
      return {
        key, label: def.label, module: def.module, kind: def.kind, value: r ? r.value : def.example, isDefault: !r,
        updatedBy: r?.updatedByUser?.email ?? null, updatedAt: r?.updatedAt ?? null,
      };
    });
  }

  async setSetting(key: string, value: unknown, user: AuthUser) {
    const def = SETTINGS[key];
    if (!def) throw new NotFoundException(`Réglage « ${key} » inconnu (voir GET /admin/settings)`);
    if (value === undefined) throw new BadRequestException('Indiquez la nouvelle valeur (value)');
    const err = def.check(value);
    if (err) throw new BadRequestException(`${def.label} : ${err}`);
    await this.prisma.withAudit(async (tx) => {
      const r = await tx.setting.findFirst({ where: { facilityId: null, key } });
      if (r) await tx.setting.update({ where: { id: r.id }, data: { value: value as Prisma.InputJsonValue, updatedBy: user.id, updatedAt: new Date() } });
      else await tx.setting.create({ data: { key, value: value as Prisma.InputJsonValue, description: def.label, updatedBy: user.id } });
    });
    return (await this.settings()).find((s) => s.key === key);
  }

  // ------------------------------------------------------------------
  // Tarifs des actes
  // ------------------------------------------------------------------
  async acts(q: CatalogQueryDto) {
    const rows = await this.prisma.medicalAct.findMany({
      where: {
        ...(q.includeInactive ? {} : { isActive: true }), ...(q.category ? { category: q.category as never } : {}),
        ...(q.q ? { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      include: { specialty: true }, orderBy: [{ category: 'asc' }, { code: 'asc' }],
    });
    return rows.map((a) => ({ id: a.id, code: a.code, name: a.name, category: a.category, specialty: a.specialty?.code ?? null, price: num(a.price), isActive: a.isActive }));
  }

  async createAct(dto: CreateActDto) {
    if (await this.prisma.medicalAct.findUnique({ where: { code: dto.code } })) throw CODE_TAKEN('L\'acte', dto.code);
    const specialtyId = await this.specialty(dto.specialtyCode);
    await this.prisma.withAudit((tx) => tx.medicalAct.create({ data: { code: dto.code, name: dto.name, category: dto.category as never, price: dto.price, specialtyId, isActive: dto.isActive ?? true } }));
    return (await this.acts({ q: dto.code, includeInactive: true })).find((a) => a.code === dto.code);
  }

  async updateAct(code: string, dto: ActDto) {
    const a = await this.prisma.medicalAct.findUnique({ where: { code } });
    if (!a) throw new NotFoundException(`Acte « ${code} » introuvable`);
    if (dto.isActive === false) {
      const rooms = await this.prisma.room.count({ where: { dailyActId: a.id, isActive: true } });
      if (rooms) throw new ConflictException(`Cet acte est le tarif journalier de ${rooms} chambre(s) : changez d'abord leur tarif`);
    }
    const specialtyId = dto.specialtyCode !== undefined ? await this.specialty(dto.specialtyCode) : undefined;
    await this.prisma.withAudit((tx) => tx.medicalAct.update({
      where: { code }, data: { name: dto.name, price: dto.price, category: dto.category as never, specialtyId, isActive: dto.isActive },
    }));
    return (await this.acts({ q: code, includeInactive: true })).find((x) => x.code === code);
  }

  // ------------------------------------------------------------------
  // Médicaments
  // ------------------------------------------------------------------
  async drugs(q: CatalogQueryDto) {
    const rows = await this.prisma.drug.findMany({
      where: {
        ...(q.includeInactive ? {} : { isActive: true }),
        ...(q.q ? { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }, { dci: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { name: 'asc' },
    });
    return rows.map((d) => ({
      id: d.id, code: d.code, name: d.name, dci: d.dci, form: d.form, strength: d.strength, dispensingUnit: d.dispensingUnit, unitPrice: num(d.unitPrice),
      reorderLevel: d.reorderLevel, isCritical: d.isCritical, isControlled: d.isControlled, requiresPrescription: d.requiresPrescription, isActive: d.isActive,
    }));
  }

  async createDrug(dto: CreateDrugDto) {
    if (await this.prisma.drug.findUnique({ where: { code: dto.code } })) throw CODE_TAKEN('Le médicament', dto.code);
    await this.prisma.withAudit((tx) => tx.drug.create({
      data: {
        code: dto.code, name: dto.name, dci: dto.dci, form: dto.form, strength: dto.strength ?? null, dispensingUnit: dto.dispensingUnit,
        defaultRoute: (dto.defaultRoute ?? 'oral') as never, therapeuticClass: dto.therapeuticClass ?? null, unitPrice: dto.unitPrice,
        reorderLevel: dto.reorderLevel ?? 0, isCritical: dto.isCritical ?? false, isControlled: dto.isControlled ?? false,
        requiresPrescription: dto.requiresPrescription ?? true, isActive: dto.isActive ?? true,
      },
    }));
    return (await this.drugs({ q: dto.code, includeInactive: true })).find((d) => d.code === dto.code);
  }

  async updateDrug(code: string, dto: DrugDto) {
    const d = await this.prisma.drug.findUnique({ where: { code } });
    if (!d) throw new NotFoundException(`Médicament « ${code} » introuvable`);
    if (dto.isActive === false) {
      const stock = await this.prisma.stockBatch.aggregate({ where: { drugId: d.id }, _sum: { qtyReserved: true } });
      if ((stock._sum.qtyReserved ?? 0) > 0) throw new ConflictException('Des boîtes de ce médicament sont mises de côté pour des délivrances préparées : terminez-les d\'abord');
    }
    await this.prisma.withAudit((tx) => tx.drug.update({
      where: { code },
      data: {
        name: dto.name, unitPrice: dto.unitPrice, reorderLevel: dto.reorderLevel, isCritical: dto.isCritical,
        requiresPrescription: dto.requiresPrescription, isControlled: dto.isControlled, isActive: dto.isActive,
      },
    }));
    return (await this.drugs({ q: code, includeInactive: true })).find((x) => x.code === code);
  }

  // ------------------------------------------------------------------
  // Assurances
  // ------------------------------------------------------------------
  async insurers(q: CatalogQueryDto) {
    const rows = await this.prisma.insurer.findMany({
      where: q.includeInactive ? {} : { isActive: true }, include: { patientInsurances: { select: { id: true } } }, orderBy: { name: 'asc' },
    });
    return rows.map((i) => ({
      id: i.id, code: i.code, name: i.name, insurerType: i.insurerType, defaultCoveragePct: num(i.defaultCoveragePct), phone: i.phone, email: i.email,
      address: i.address, isActive: i.isActive, insuredPatients: i.patientInsurances.length,
    }));
  }

  async createInsurer(dto: CreateInsurerDto) {
    if (await this.prisma.insurer.findUnique({ where: { code: dto.code } })) throw CODE_TAKEN('L\'assurance', dto.code);
    await this.prisma.withAudit((tx) => tx.insurer.create({
      data: {
        code: dto.code, name: dto.name, insurerType: dto.insurerType as never, defaultCoveragePct: dto.defaultCoveragePct,
        phone: dto.phone ?? null, email: dto.email ?? null, address: dto.address ?? null, isActive: dto.isActive ?? true,
      },
    }));
    return (await this.insurers({ includeInactive: true })).find((i) => i.code === dto.code);
  }

  async updateInsurer(code: string, dto: InsurerDto) {
    if (!(await this.prisma.insurer.findUnique({ where: { code } }))) throw new NotFoundException(`Assurance « ${code} » introuvable`);
    await this.prisma.withAudit((tx) => tx.insurer.update({
      where: { code },
      data: { name: dto.name, insurerType: dto.insurerType as never, defaultCoveragePct: dto.defaultCoveragePct, phone: dto.phone, email: dto.email, address: dto.address, isActive: dto.isActive },
    }));
    return (await this.insurers({ includeInactive: true })).find((i) => i.code === code);
  }

  // ------------------------------------------------------------------
  // Chambres et lits
  // ------------------------------------------------------------------
  async rooms() {
    const rows = await this.prisma.room.findMany({ include: { department: true, dailyAct: true, beds: { orderBy: { label: 'asc' } } }, orderBy: { roomNo: 'asc' } });
    return rows.map((r) => ({
      id: r.id, roomNo: r.roomNo, roomType: r.roomType, floor: r.floor, department: r.department?.code ?? null,
      dailyAct: r.dailyAct ? { code: r.dailyAct.code, name: r.dailyAct.name, price: num(r.dailyAct.price) } : null, isActive: r.isActive,
      beds: r.beds.map((b) => ({ id: b.id, label: b.label, status: b.status })),
    }));
  }

  async createRoom(dto: CreateRoomDto, user: AuthUser) {
    const facilityId = await this.facility(user);
    if (await this.prisma.room.findFirst({ where: { facilityId, roomNo: dto.roomNo } })) throw CODE_TAKEN('La chambre', dto.roomNo);
    if (new Set(dto.beds).size !== dto.beds.length) throw new BadRequestException('Le même nom de lit apparaît deux fois');
    const taken = await this.prisma.bed.findMany({ where: { label: { in: dto.beds }, room: { facilityId } } });
    if (taken.length) throw new ConflictException(`Lit déjà existant : ${taken.map((b) => b.label).join(', ')}`);
    const departmentId = await this.department(facilityId, dto.departmentCode ?? 'HOSP');
    const act = await this.roomAct(dto.dailyActCode);
    await this.prisma.withAudit(async (tx) => {
      const r = await tx.room.create({ data: { facilityId, departmentId, roomNo: dto.roomNo, roomType: dto.roomType, floor: dto.floor ?? null, dailyActId: act.id, isActive: dto.isActive ?? true } });
      await tx.bed.createMany({ data: dto.beds.map((label) => ({ roomId: r.id, label })) });
    });
    return (await this.rooms()).find((r) => r.roomNo === dto.roomNo);
  }

  async updateRoom(id: string, dto: RoomDto, user: AuthUser) {
    const facilityId = await this.facility(user);
    const r = await this.prisma.room.findFirst({ where: { id, facilityId }, include: { beds: true } });
    if (!r) throw new NotFoundException('Chambre introuvable');
    if (dto.isActive === false && r.beds.some((b) => b.status === 'occupied')) throw new ConflictException('Un patient occupe cette chambre : transférez-le d\'abord');
    const departmentId = dto.departmentCode ? await this.department(facilityId, dto.departmentCode) : undefined;
    const act = dto.dailyActCode ? await this.roomAct(dto.dailyActCode) : undefined;
    await this.prisma.withAudit((tx) => tx.room.update({ where: { id }, data: { roomType: dto.roomType, floor: dto.floor, departmentId, dailyActId: act?.id, isActive: dto.isActive } }));
    return (await this.rooms()).find((x) => x.id === id);
  }

  async addBed(roomId: string, dto: AddBedDto, user: AuthUser) {
    const facilityId = await this.facility(user);
    const r = await this.prisma.room.findFirst({ where: { id: roomId, facilityId } });
    if (!r) throw new NotFoundException('Chambre introuvable');
    if (await this.prisma.bed.findFirst({ where: { label: dto.label, room: { facilityId } } })) throw CODE_TAKEN('Le lit', dto.label);
    await this.prisma.withAudit((tx) => tx.bed.create({ data: { roomId, label: dto.label } }));
    return (await this.rooms()).find((x) => x.id === roomId);
  }

  // ------------------------------------------------------------------
  // Analyses et examens d'imagerie (prix, délais, consignes)
  // ------------------------------------------------------------------
  async labTests() {
    const rows = await this.prisma.labTest.findMany({ where: { parentTestId: null }, orderBy: { code: 'asc' } });
    return rows.map((t) => ({ code: t.code, name: t.name, price: num(t.price), turnaroundHours: t.turnaroundHours, isActive: t.isActive }));
  }

  async updateLabTest(code: string, dto: CatalogPriceDto) {
    const t = await this.prisma.labTest.findUnique({ where: { code } });
    if (!t) throw new NotFoundException(`Analyse « ${code} » introuvable`);
    if (t.parentTestId) throw new BadRequestException('Composant d\'un bilan : modifiez le bilan lui-même');
    await this.prisma.withAudit((tx) => tx.labTest.update({ where: { code }, data: { price: dto.price, turnaroundHours: dto.turnaroundHours, isActive: dto.isActive } }));
    return (await this.labTests()).find((x) => x.code === code);
  }

  async imagingExams() {
    const rows = await this.prisma.imagingExam.findMany({ orderBy: { code: 'asc' } });
    return rows.map((e) => ({ code: e.code, name: e.name, modality: e.modality, price: num(e.price), durationMinutes: e.durationMinutes, preparation: e.preparation, isActive: e.isActive }));
  }

  async updateImagingExam(code: string, dto: CatalogPriceDto) {
    if (!(await this.prisma.imagingExam.findUnique({ where: { code } }))) throw new NotFoundException(`Examen « ${code} » introuvable`);
    await this.prisma.withAudit((tx) => tx.imagingExam.update({ where: { code }, data: { price: dto.price, preparation: dto.preparation, isActive: dto.isActive } }));
    return (await this.imagingExams()).find((x) => x.code === code);
  }

  // ------------------------------------------------------------------
  private async specialty(code?: string | null) {
    if (!code) return null;
    const s = await this.prisma.specialty.findFirst({ where: { code, isActive: true } });
    if (!s) throw new BadRequestException(`Spécialité « ${code} » inconnue`);
    return s.id;
  }

  private async department(facilityId: string, code: string) {
    const d = await this.prisma.department.findFirst({ where: { facilityId, code } });
    if (!d) throw new BadRequestException(`Service « ${code} » inconnu`);
    return d.id;
  }

  private async roomAct(code: string) {
    const a = await this.prisma.medicalAct.findFirst({ where: { code, isActive: true } });
    if (!a) throw new BadRequestException(`Acte « ${code} » inconnu`);
    if (a.category !== 'room_day') throw new BadRequestException(`L'acte « ${code} » n'est pas un tarif de journée d'hospitalisation`);
    return a;
  }

  private async facility(user: AuthUser) {
    const s = user.staffId ? await this.prisma.staff.findUnique({ where: { id: user.staffId } }) : null;
    if (s) return s.facilityId;
    const f = await this.prisma.facility.findFirst();
    if (!f) throw new ConflictException('Aucun établissement configuré');
    return f.id;
  }
}
