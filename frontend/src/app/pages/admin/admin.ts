import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { LowerCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ConfirmationService } from 'primeng/api';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { MultiSelect } from 'primeng/multiselect';
import { Checkbox } from 'primeng/checkbox';
import { ToggleSwitch } from 'primeng/toggleswitch';
import { Textarea } from 'primeng/textarea';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Catalogs } from './catalogs';

interface UserRow {
  id: string; email: string; phone: string | null; status: string; lockedUntil: string | null; failedLogins: number; mustChangePassword: boolean; mfaEnabled: boolean;
  preferredLanguage: string; roles: { code: string; name: string }[]; staff: { id: string; name: string; staffType: string; department: string | null; specialty: string | null; licenseNo: string | null } | null;
  lastLoginAt: string | null; createdAt: string; openSessions?: { id?: string; createdAt?: string; ip?: string; userAgent?: string; expiresAt?: string }[]; recentLogins?: { at?: string; ip?: string; success?: boolean; action?: string }[];
}
interface Role { code: string; name: string; description: string | null; isSystem: boolean; requiresMfa: boolean; activeUsers: number; permissions: string[] }
interface PermGroup { module: string; permissions: { code: string; description: string }[] }
interface Setting { key: string; label: string; module: string; kind: 'boolean' | 'integer' | 'object'; value: unknown; isDefault: boolean; updatedBy: string | null; updatedAt: string | null }

const STAFF_TYPES = ['doctor', 'nurse', 'midwife', 'pharmacist', 'lab_technician', 'biologist', 'radiologist', 'receptionist', 'cashier', 'finance', 'admin', 'director', 'other'];

/** Administration : comptes, rôles et permissions, paramètres, catalogues et tarifs, chambres (CDC § 10). */
@Component({
  selector: 'app-admin',
  imports: [FormsModule, LowerCasePipe, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, InputNumber, Select, MultiSelect, Checkbox, ToggleSwitch, Textarea, IconField, InputIcon, TableModule, Catalogs, TPipe, ...FORMAT_PIPES],
  templateUrl: './admin.html',
  styleUrl: './admin.scss',
})
export class Admin implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmationService);
  readonly sev = sev;

  tab = sessionStorage.getItem('mhv.admTab') ?? (this.auth.can('admin:users') ? 'users' : this.auth.can('admin:roles') ? 'roles' : 'settings');
  readonly busy = signal(false);

  // ---------- utilisateurs
  q = ''; roleFilter: string | null = null; statusFilter: string | null = null;
  readonly users = signal<UserRow[]>([]); readonly uTotal = signal(0); readonly uFirst = signal(0); readonly uLoading = signal(false);
  private lastU: TableLazyLoadEvent = { first: 0, rows: 20 };
  private t?: ReturnType<typeof setTimeout>;
  readonly user = signal<UserRow | null>(null);
  userRoles: string[] = [];
  readonly newOpen = signal(false);
  nu = { email: '', phone: '', roles: [] as string[], staffType: 'nurse', title: '', lastName: '', firstName: '', departmentCode: '', specialtyCode: '', licenseNo: '' };
  readonly temp = signal<{ email: string; password: string } | null>(null);
  readonly reasonFor = signal<'disable' | 'mfa' | null>(null); reason = '';

  // ---------- rôles
  readonly roles = signal<Role[]>([]);
  readonly perms = signal<PermGroup[]>([]);
  readonly role = signal<Role | null>(null);
  rolePerms: Record<string, boolean> = {};
  readonly roleNewOpen = signal(false);
  nr = { code: '', name: '', description: '' };

  // ---------- paramètres
  readonly settings = signal<Setting[]>([]);
  readonly settingGroups = computed(() => {
    const m = new Map<string, Setting[]>();
    for (const s of this.settings()) m.set(s.module, [...(m.get(s.module) ?? []), s]);
    return [...m.entries()].map(([module, items]) => ({ module, items }));
  });
  drafts: Record<string, unknown> = {};

  readonly roleOpts = computed(() => this.roles().map((r) => ({ value: r.code, label: r.name })));
  readonly staffOpts = computed(() => { this.i18n.lang(); return STAFF_TYPES.map((v) => ({ value: v, label: this.i18n.t(`adm.staffTypes.${v}`) })); });
  readonly statusOpts = computed(() => { this.i18n.lang(); return ['active', 'locked', 'disabled'].map((v) => ({ value: v, label: this.i18n.t(`adm.userStatus.${v}`) })); });
  readonly deptOpts = ['MG', 'PED', 'GYN', 'HOSP', 'LAB', 'IMG', 'PHA', 'ADM'].map((v) => ({ value: v, label: v }));
  readonly specOpts = ['MG', 'PED', 'GYN', 'CARD'].map((v) => ({ value: v, label: v }));

  ngOnInit() {
    if (this.auth.can('admin:users', 'admin:roles')) void this.loadRoles();
    if (this.auth.can('admin:settings')) void this.loadSettings();
  }
  setTab(t: string) { this.tab = t; sessionStorage.setItem('mhv.admTab', t); }

  // ================= utilisateurs
  soon() { clearTimeout(this.t); this.t = setTimeout(() => this.refreshUsers(), 300); }
  refreshUsers() { this.uFirst.set(0); void this.loadUsers({ ...this.lastU, first: 0 }); }
  async loadUsers(e: TableLazyLoadEvent) {
    this.lastU = e; const pageSize = e.rows ?? 20; this.uLoading.set(true);
    try {
      const p = await this.api.get<Page<UserRow>>('/admin/users', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, q: this.q.trim() || undefined, role: this.roleFilter, status: this.statusFilter });
      this.users.set(p.data); this.uTotal.set(p.meta.total);
    } finally { this.uLoading.set(false); }
  }
  async openUser(u: UserRow) {
    const full = await this.api.get<UserRow>(`/admin/users/${u.id}`);
    this.user.set(full); this.userRoles = full.roles.map((r) => r.code);
  }
  async saveRoles() {
    const u = this.user(); if (!u) return;
    await this.api.put(`/admin/users/${u.id}/roles`, { roles: this.userRoles });
    this.notify.ok(this.i18n.t('adm.rolesSaved')); await this.openUser(u); this.refreshUsers();
  }
  async act(what: 'enable' | 'unlock' | 'revoke-sessions' | 'reset-password') {
    const u = this.user(); if (!u) return;
    const r = await this.api.post<{ temporaryPassword?: string }>(`/admin/users/${u.id}/${what}`, {});
    if (r?.temporaryPassword) this.temp.set({ email: u.email, password: r.temporaryPassword });
    else this.notify.ok(this.i18n.t('adm.done'));
    await this.openUser(u); this.refreshUsers();
  }
  askReset() {
    this.confirm.confirm({ header: this.i18n.t('adm.resetPassword'), message: this.i18n.t('adm.tempHelp'), acceptLabel: this.i18n.t('common.confirm'), rejectLabel: this.i18n.t('common.cancel'), accept: () => void this.act('reset-password') });
  }
  async doReason() {
    const u = this.user(); const w = this.reasonFor(); if (!u || !w) return;
    await this.api.post(w === 'disable' ? `/admin/users/${u.id}/disable` : `/admin/users/${u.id}/mfa/reset`, { reason: this.reason.trim() });
    this.reasonFor.set(null); this.reason = ''; this.notify.ok(this.i18n.t('adm.done')); await this.openUser(u); this.refreshUsers();
  }
  openNew() { this.nu = { email: '', phone: '', roles: [], staffType: 'nurse', title: '', lastName: '', firstName: '', departmentCode: '', specialtyCode: '', licenseNo: '' }; this.newOpen.set(true); }
  newValid() { const n = this.nu; return /.+@.+\..+/.test(n.email) && n.roles.length > 0 && n.lastName.trim() && n.firstName.trim(); }
  async createUser() {
    const n = this.nu;
    this.busy.set(true);
    try {
      const r = await this.api.post<{ id: string; email: string; temporaryPassword: string }>('/admin/users', {
        email: n.email.trim().toLowerCase(), phone: n.phone.trim() || undefined, roles: n.roles,
        staff: { staffType: n.staffType, title: n.title.trim() || undefined, lastName: n.lastName.trim().toUpperCase(), firstName: n.firstName.trim(),
          departmentCode: n.departmentCode || undefined, specialtyCode: n.specialtyCode || undefined, licenseNo: n.licenseNo.trim() || undefined },
      });
      this.newOpen.set(false); this.notify.ok(this.i18n.t('adm.created'));
      this.temp.set({ email: r.email, password: r.temporaryPassword }); this.refreshUsers();
    } finally { this.busy.set(false); }
  }
  async copy(text: string) { await navigator.clipboard?.writeText(text).catch(() => {}); this.notify.ok(this.i18n.t('adm.copied')); }

  // ================= rôles
  async loadRoles() {
    const [r, p] = await Promise.all([this.api.get<Role[]>('/admin/roles'), this.auth.can('admin:roles') ? this.api.get<PermGroup[]>('/admin/permissions') : Promise.resolve([])]);
    this.roles.set(r); this.perms.set(p);
  }
  openRole(r: Role) { this.role.set(r); this.rolePerms = Object.fromEntries(r.permissions.map((p) => [p, true])); }
  groupAll(g: PermGroup) { return g.permissions.every((p) => this.rolePerms[p.code]); }
  toggleGroup(g: PermGroup, v: boolean) { for (const p of g.permissions) this.rolePerms[p.code] = v; }
  selectedPerms() { return Object.entries(this.rolePerms).filter(([, v]) => v).map(([k]) => k); }
  async savePerms() {
    const r = this.role(); if (!r) return;
    await this.api.put(`/admin/roles/${r.code}/permissions`, { permissions: this.selectedPerms() });
    this.notify.ok(this.i18n.t('adm.permsSaved')); this.role.set(null); await this.loadRoles();
  }
  async createRole() {
    await this.api.post('/admin/roles', { code: this.nr.code.trim().toUpperCase(), name: this.nr.name.trim(), description: this.nr.description.trim() || undefined, permissions: [] });
    this.roleNewOpen.set(false); await this.loadRoles();
    const r = this.roles().find((x) => x.code === this.nr.code.trim().toUpperCase()); if (r) this.openRole(r);
    this.nr = { code: '', name: '', description: '' };
  }
  deleteRole(r: Role) {
    this.confirm.confirm({ header: this.i18n.t('adm.deleteRole'), message: `${r.name} (${r.code}) ?`, acceptLabel: this.i18n.t('common.delete'), rejectLabel: this.i18n.t('common.cancel'),
      acceptButtonStyleClass: 'p-button-danger', accept: async () => { await this.api.delete(`/admin/roles/${r.code}`); this.role.set(null); await this.loadRoles(); } });
  }

  // ================= paramètres
  async loadSettings() {
    const s = await this.api.get<Setting[]>('/admin/settings');
    this.settings.set(s);
    this.drafts = Object.fromEntries(s.map((x) => [x.key, structuredClone(x.value)]));
  }
  isObj(v: unknown): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v); }
  isArr(v: unknown): v is unknown[] { return Array.isArray(v); }
  entries(v: unknown) {
    const order = ['enabled', 'start', 'end'];
    return Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  }
  fieldLabel(k: string) { return /^\d+$/.test(k) ? this.i18n.t('adm.perDay', { n: k }) : this.i18n.t(`adm.fields.${k}`) === `adm.fields.${k}` ? k : this.i18n.t(`adm.fields.${k}`); }
  moduleLabel(m: string) { const k = `adm.modules.${m}`; const t = this.i18n.t(k); return t === k ? m : t; }
  join(v: unknown) { return (v as unknown[]).join(', '); }
  setNested(key: string, field: string, text: string) { (this.drafts[key] as Record<string, unknown>)[field] = text.split(',').map((x) => x.trim()).filter(Boolean); }
  typeOf(v: unknown) { return typeof v; }
  arrText(key: string) { return (this.drafts[key] as unknown[]).join(', '); }
  setArr(key: string, text: string) { this.drafts[key] = text.split(',').map((x) => x.trim()).filter(Boolean); }
  changed(s: Setting) { return JSON.stringify(this.drafts[s.key]) !== JSON.stringify(s.value); }
  async saveSetting(s: Setting) {
    await this.api.put(`/admin/settings/${encodeURIComponent(s.key)}`, { value: this.drafts[s.key] });
    this.notify.ok(this.i18n.t('adm.settingSaved')); await this.loadSettings();
  }
}
