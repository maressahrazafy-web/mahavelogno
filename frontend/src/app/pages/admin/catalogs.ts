import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { SelectButton } from 'primeng/selectbutton';
import { Checkbox } from 'primeng/checkbox';
import { ToggleSwitch } from 'primeng/toggleswitch';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { TableModule } from 'primeng/table';
import { Api } from '../../core/api';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';

type Kind = 'acts' | 'drugs' | 'insurers' | 'lab-tests' | 'imaging-exams';
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Room { id: string; roomNo: string; roomType: string; floor: string | null; department: string | null; dailyAct: { code: string; name: string; price: number } | null; isActive: boolean; beds: { id: string; label: string; status: string }[] }

const ACT_CATS = ['consultation', 'procedure', 'nursing', 'room_day', 'certificate', 'administrative', 'other'];
const INS_TYPES = ['insurance', 'mutual', 'employer', 'ngo', 'state', 'other'];
const ROOM_TYPES = ['standard', 'double', 'private', 'vip', 'icu', 'maternity', 'pediatric', 'isolation', 'observation'];

/** Catalogues et tarifs (actes, médicaments, assurances, analyses, imagerie) ; chambres et lits. */
@Component({
  selector: 'app-catalogs',
  imports: [FormsModule, Button, Tag, Dialog, InputText, InputNumber, Select, SelectButton, Checkbox, ToggleSwitch, IconField, InputIcon, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  @if (mode() === 'catalogs') {
    <div class="filters">
      <p-selectbutton [options]="kindOpts()" [(ngModel)]="kind" optionLabel="label" optionValue="value" [allowEmpty]="false" (onChange)="load()" />
      <p-iconfield class="grow"><p-inputicon styleClass="pi pi-search" /><input pInputText class="w-full" [(ngModel)]="q" [placeholder]="'common.search' | t" /></p-iconfield>
      <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="inactive" (onChange)="load()" /> {{ 'adm.includeInactive' | t }}</label>
      @if (canAdd()) { <p-button [label]="'adm.add' | t" icon="pi pi-plus" (onClick)="openNew()" /> }
    </div>
    <div class="card flush">
      <p-table [value]="filtered()" [rowHover]="true" [paginator]="filtered().length > 25" [rows]="25" dataKey="code" editMode="row">
        <ng-template #header><tr>
          <th>{{ 'adm.code' | t }}</th><th>{{ 'adm.name' | t }}</th>
          @switch (kind) {
            @case ('acts') { <th>{{ 'adm.category' | t }}</th><th class="n">{{ 'adm.price' | t }}</th> }
            @case ('drugs') { <th>{{ 'adm.form' | t }}</th><th class="n">{{ 'adm.price' | t }}</th><th class="n">{{ 'adm.reorderLevel' | t }}</th><th></th> }
            @case ('insurers') { <th>{{ 'adm.insurerType' | t }}</th><th class="n">{{ 'adm.coverage' | t }}</th><th class="n">{{ 'adm.insured' | t }}</th> }
            @case ('lab-tests') { <th class="n">{{ 'adm.price' | t }}</th><th class="n">{{ 'adm.turnaround' | t }}</th> }
            @case ('imaging-exams') { <th>{{ 'imaging.modality' | t }}</th><th class="n">{{ 'adm.price' | t }}</th><th class="n">{{ 'adm.duration' | t }}</th> }
          }
          <th>{{ 'adm.active' | t }}</th><th style="width: 110px"></th>
        </tr></ng-template>
        <ng-template #body let-r let-editing="editing" let-ri="rowIndex">
          <tr [pEditableRow]="r" [class.off]="!r.isActive">
            <td class="mono small">{{ r.code }}</td>
            <td><p-cellEditor><ng-template #input><input pInputText [(ngModel)]="r.name" [disabled]="!nameEditable()" class="w-full" /></ng-template><ng-template #output><b>{{ r.name }}</b>@if (r.dci) { <div class="tiny muted">{{ r.dci }} · {{ r.strength }}</div> }</ng-template></p-cellEditor></td>
            @switch (kind) {
              @case ('acts') {
                <td><p-cellEditor><ng-template #input><p-select [options]="catOpts()" [(ngModel)]="r.category" optionLabel="label" optionValue="value" appendTo="body" /></ng-template><ng-template #output>{{ 'adm.actCategories.' + r.category | t }}</ng-template></p-cellEditor></td>
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.price" [min]="0" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.price | ar }}</ng-template></p-cellEditor></td>
              }
              @case ('drugs') {
                <td class="small">{{ r.form }} · {{ r.dispensingUnit }}</td>
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.unitPrice" [min]="0" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.unitPrice | ar }}</ng-template></p-cellEditor></td>
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.reorderLevel" [min]="0" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.reorderLevel }}</ng-template></p-cellEditor></td>
                <td><div class="row wrap">@if (r.isCritical) { <span class="pill danger">{{ 'adm.critical' | t }}</span> }@if (r.isControlled) { <span class="pill warn">{{ 'adm.controlled' | t }}</span> }</div></td>
              }
              @case ('insurers') {
                <td>{{ 'adm.insurerTypes.' + r.insurerType | t }}</td>
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.defaultCoveragePct" [min]="0" [max]="100" suffix=" %" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.defaultCoveragePct }} %</ng-template></p-cellEditor></td>
                <td class="n">{{ r.insuredPatients ?? '—' }}</td>
              }
              @case ('lab-tests') {
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.price" [min]="0" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.price | ar }}</ng-template></p-cellEditor></td>
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.turnaroundHours" [min]="0" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.turnaroundHours }} h</ng-template></p-cellEditor></td>
              }
              @case ('imaging-exams') {
                <td>{{ 'imaging.modalities.' + r.modality | t }}</td>
                <td class="n"><p-cellEditor><ng-template #input><p-inputnumber locale="fr-FR" [(ngModel)]="r.price" [min]="0" inputStyleClass="nn" /></ng-template><ng-template #output>{{ r.price | ar }}</ng-template></p-cellEditor></td>
                <td class="n">{{ r.durationMinutes }} min</td>
              }
            }
            <td><p-cellEditor><ng-template #input><p-toggleswitch [(ngModel)]="r.isActive" /></ng-template><ng-template #output><p-tag [severity]="r.isActive ? 'success' : 'secondary'" [value]="(r.isActive ? 'adm.active' : 'adm.inactive') | t" /></ng-template></p-cellEditor></td>
            <td class="n">
              @if (!editing) { <p-button pInitEditableRow icon="pi pi-pencil" [text]="true" [rounded]="true" (onClick)="startEdit(r)" /> }
              @else { <p-button pSaveEditableRow icon="pi pi-check" [text]="true" [rounded]="true" severity="success" (onClick)="save(r)" /><p-button pCancelEditableRow icon="pi pi-times" [text]="true" [rounded]="true" severity="secondary" (onClick)="cancelEdit(r, ri)" /> }
            </td>
          </tr>
        </ng-template>
        <ng-template #emptymessage><tr><td colspan="8"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
      </p-table>
    </div>
  } @else {
    <div class="filters"><span class="grow"></span><p-button [label]="'adm.newRoom' | t" icon="pi pi-plus" (onClick)="openRoom()" /></div>
    <div class="rooms">
      @for (r of rooms(); track r.id) {
        <div class="card room" [class.off]="!r.isActive">
          <div class="row"><b class="grow">{{ 'hosp.room' | t }} {{ r.roomNo }}</b><span class="pill">{{ 'adm.roomTypes.' + r.roomType | t }}</span>
            <p-button icon="pi pi-pencil" [text]="true" [rounded]="true" size="small" (onClick)="openRoom(r)" /></div>
          <div class="small muted">@if (r.floor) { {{ 'hosp.floor' | t }} {{ r.floor }} · }{{ r.department ?? '—' }}@if (r.dailyAct) { · {{ r.dailyAct.name }} · {{ r.dailyAct.price | ar }} }</div>
          <div class="beds">@for (b of r.beds; track b.id) { <span class="pill">{{ b.label }} · {{ 'hosp.bedStatuses.' + b.status | t }}</span> }</div>
          <div class="row"><input pInputText class="bl" [(ngModel)]="newBed[r.id]" [placeholder]="r.roomNo + '-C'" /><p-button icon="pi pi-plus" size="small" [label]="'adm.addBed' | t" [text]="true" [disabled]="!newBed[r.id]?.trim()" (onClick)="addBed(r)" /></div>
        </div>
      }
    </div>
  }

  <!-- Ajout catalogue -->
  <p-dialog [(visible)]="newOpen" [modal]="true" [header]="('adm.add' | t) + ' · ' + (kindLabel())" [style]="{ width: 'min(640px, 96vw)' }">
    <div class="form-grid">
      <div class="field"><label>{{ 'adm.code' | t }}</label><input pInputText class="mono" [(ngModel)]="n['code']" /></div>
      <div class="field"><label>{{ 'adm.name' | t }}</label><input pInputText [(ngModel)]="n['name']" /></div>
      @if (kind === 'acts') {
        <div class="field"><label>{{ 'adm.category' | t }}</label><p-select [options]="catOpts()" [(ngModel)]="n['category']" optionLabel="label" optionValue="value" appendTo="body" /></div>
        <div class="field"><label>{{ 'adm.price' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="n['price']" [min]="0" suffix=" Ar" /></div>
      }
      @if (kind === 'drugs') {
        <div class="field"><label>{{ 'adm.dci' | t }}</label><input pInputText [(ngModel)]="n['dci']" /></div>
        <div class="field"><label>{{ 'adm.form' | t }}</label><input pInputText [(ngModel)]="n['form']" placeholder="comprimé" /></div>
        <div class="field"><label>{{ 'adm.strength' | t }}</label><input pInputText [(ngModel)]="n['strength']" placeholder="500 mg" /></div>
        <div class="field"><label>{{ 'adm.unit' | t }}</label><input pInputText [(ngModel)]="n['dispensingUnit']" placeholder="comprimé" /></div>
        <div class="field"><label>{{ 'adm.price' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="n['unitPrice']" [min]="0" suffix=" Ar" /></div>
        <div class="field"><label>{{ 'adm.reorderLevel' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="n['reorderLevel']" [min]="0" /></div>
        <div class="field full row wrap"><label class="chk"><p-checkbox [binary]="true" [(ngModel)]="n['requiresPrescription']" /> {{ 'adm.rx' | t }}</label>
          <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="n['isCritical']" /> {{ 'adm.critical' | t }}</label>
          <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="n['isControlled']" /> {{ 'adm.controlled' | t }}</label></div>
      }
      @if (kind === 'insurers') {
        <div class="field"><label>{{ 'adm.insurerType' | t }}</label><p-select [options]="insOpts()" [(ngModel)]="n['insurerType']" optionLabel="label" optionValue="value" appendTo="body" /></div>
        <div class="field"><label>{{ 'adm.coverage' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="n['defaultCoveragePct']" [min]="0" [max]="100" suffix=" %" /></div>
        <div class="field"><label>{{ 'adm.phone' | t }}</label><input pInputText [(ngModel)]="n['phone']" /></div>
        <div class="field"><label>{{ 'adm.email' | t }}</label><input pInputText [(ngModel)]="n['email']" /></div>
      }
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="newOpen.set(false)" />
      <p-button [label]="'common.save' | t" icon="pi pi-check" [disabled]="!n['code']?.trim() || !n['name']?.trim()" (onClick)="create()" /></ng-template>
  </p-dialog>

  <!-- Chambre -->
  <p-dialog [visible]="!!room()" (visibleChange)="!$event && room.set(null)" [modal]="true" [header]="room()?.id ? ('hosp.room' | t) + ' ' + room()?.roomNo : ('adm.newRoom' | t)" [style]="{ width: 'min(560px, 96vw)' }">
    @if (room(); as r) {
      <div class="form-grid">
        <div class="field"><label>{{ 'adm.roomNo' | t }}</label><input pInputText [(ngModel)]="r.roomNo" [disabled]="!!r.id" /></div>
        <div class="field"><label>{{ 'adm.roomType' | t }}</label><p-select [options]="roomOpts()" [(ngModel)]="r.roomType" optionLabel="label" optionValue="value" appendTo="body" /></div>
        <div class="field"><label>{{ 'adm.floor' | t }}</label><input pInputText [(ngModel)]="r.floor" /></div>
        <div class="field"><label>{{ 'adm.department' | t }}</label><input pInputText [(ngModel)]="r.department" placeholder="HOSP" /></div>
        <div class="field full"><label>{{ 'adm.dailyAct' | t }}</label><p-select [options]="roomActs()" [(ngModel)]="r.dailyActCode" optionLabel="label" optionValue="value" appendTo="body" /></div>
        @if (!r.id) { <div class="field full"><label>{{ 'adm.bedLabels' | t }}</label><input pInputText [(ngModel)]="r.bedsText" placeholder="104-A, 104-B" /></div> }
        @else { <div class="field full"><label class="chk"><p-toggleswitch [(ngModel)]="r.isActive" /> {{ 'adm.active' | t }}</label></div> }
      </div>
    }
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="room.set(null)" />
      <p-button [label]="'common.save' | t" icon="pi pi-check" [disabled]="!room()?.roomNo?.trim() || !room()?.dailyActCode" (onClick)="saveRoom()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    .filters .grow { min-width: 200px; }
    .n { text-align: right; white-space: nowrap; } .tiny { font-size: 11.5px; }
    tr.off td { opacity: .55; }
    :host ::ng-deep .nn { width: 110px; text-align: right; }
    .rooms { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); gap: 14px; }
    .room { display: flex; flex-direction: column; gap: 8px; } .room.off { opacity: .55; }
    .beds { display: flex; gap: 6px; flex-wrap: wrap; }
    .bl { width: 120px; }
  `],
})
export class Catalogs implements OnInit {
  readonly mode = input<'catalogs' | 'rooms'>('catalogs');
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  kind: Kind = 'acts';
  q = '';
  inactive = false;
  readonly rows = signal<Row[]>([]);
  private backup = new Map<string, Row>();
  readonly newOpen = signal(false);
  n: Row = {};
  readonly rooms = signal<Room[]>([]);
  readonly room = signal<Row | null>(null);
  readonly acts = signal<Row[]>([]);
  newBed: Record<string, string> = {};

  readonly kindOpts = computed(() => { this.i18n.lang(); return ([['acts', 'adm.acts'], ['drugs', 'adm.drugs'], ['insurers', 'adm.insurers'], ['lab-tests', 'adm.labTests'], ['imaging-exams', 'adm.imagingExams']] as const).map(([v, k]) => ({ value: v, label: this.i18n.t(k) })); });
  readonly catOpts = computed(() => { this.i18n.lang(); return ACT_CATS.map((v) => ({ value: v, label: this.i18n.t(`adm.actCategories.${v}`) })); });
  readonly insOpts = computed(() => { this.i18n.lang(); return INS_TYPES.map((v) => ({ value: v, label: this.i18n.t(`adm.insurerTypes.${v}`) })); });
  readonly roomOpts = computed(() => { this.i18n.lang(); return ROOM_TYPES.map((v) => ({ value: v, label: this.i18n.t(`adm.roomTypes.${v}`) })); });
  readonly roomActs = computed(() => this.acts().filter((a) => a['category'] === 'room_day').map((a) => ({ value: a['code'], label: `${a['name']} · ${a['price']} Ar` })));

  ngOnInit() { if (this.mode() === 'rooms') void this.loadRooms(); else void this.load(); }
  kindLabel() { return this.kindOpts().find((k) => k.value === this.kind)?.label ?? ''; }
  canAdd() { return ['acts', 'drugs', 'insurers'].includes(this.kind); }
  nameEditable() { return ['acts', 'drugs', 'insurers'].includes(this.kind); }
  filtered() {
    const q = this.q.trim().toLowerCase();
    return q ? this.rows().filter((r) => `${r['code']} ${r['name']} ${r['dci'] ?? ''}`.toLowerCase().includes(q)) : this.rows();
  }
  async load() {
    const p = ['acts', 'drugs', 'insurers'].includes(this.kind) ? { includeInactive: this.inactive || undefined } : undefined;
    this.rows.set(await this.api.get<Row[]>(`/admin/${this.kind}`, p));
  }
  startEdit(r: Row) { this.backup.set(r['code'], { ...r }); }
  cancelEdit(r: Row, i: number) { const b = this.backup.get(r['code']); if (b) { const rows = [...this.rows()]; const k = rows.indexOf(r); rows[k >= 0 ? k : i] = b; this.rows.set(rows); } }
  async save(r: Row) {
    let body: Row;
    switch (this.kind) {
      case 'acts': body = { name: r['name'], price: r['price'], category: r['category'], isActive: r['isActive'] }; break;
      case 'drugs': body = { name: r['name'], unitPrice: r['unitPrice'], reorderLevel: r['reorderLevel'], isActive: r['isActive'] }; break;
      case 'insurers': body = { name: r['name'], defaultCoveragePct: r['defaultCoveragePct'], isActive: r['isActive'] }; break;
      case 'lab-tests': body = { price: r['price'], turnaroundHours: r['turnaroundHours'], isActive: r['isActive'] }; break;
      default: body = { price: r['price'], isActive: r['isActive'] };
    }
    try { await this.api.patch(`/admin/${this.kind}/${encodeURIComponent(r['code'])}`, body); this.notify.ok(this.i18n.t('adm.saved')); }
    finally { await this.load(); }
  }
  openNew() {
    this.n = this.kind === 'acts' ? { category: 'procedure', price: 0 } : this.kind === 'drugs' ? { requiresPrescription: true, isCritical: false, isControlled: false, reorderLevel: 0, unitPrice: 0 } : { insurerType: 'insurance', defaultCoveragePct: 80 };
    this.newOpen.set(true);
  }
  async create() {
    const n = { ...this.n, code: String(this.n['code']).trim().toUpperCase(), name: String(this.n['name']).trim() };
    for (const k of Object.keys(n)) if (n[k] === '' || n[k] === null) delete n[k];
    await this.api.post(`/admin/${this.kind}`, n);
    this.newOpen.set(false); this.notify.ok(this.i18n.t('adm.saved')); await this.load();
  }

  async loadRooms() {
    const [r, a] = await Promise.all([this.api.get<Room[]>('/admin/rooms'), this.api.get<Row[]>('/admin/acts')]);
    this.rooms.set(r); this.acts.set(a);
  }
  openRoom(r?: Room) {
    this.room.set(r ? { id: r.id, roomNo: r.roomNo, roomType: r.roomType, floor: r.floor ?? '', department: r.department ?? '', dailyActCode: r.dailyAct?.code ?? null, isActive: r.isActive }
      : { roomNo: '', roomType: 'double', floor: '', department: 'HOSP', dailyActCode: this.roomActs()[0]?.value ?? null, bedsText: '' });
  }
  async saveRoom() {
    const r = this.room(); if (!r) return;
    const body = { roomType: r['roomType'], floor: r['floor'] || undefined, departmentCode: r['department'] || undefined, dailyActCode: r['dailyActCode'] };
    if (r['id']) await this.api.patch(`/admin/rooms/${r['id']}`, { ...body, isActive: r['isActive'] });
    else await this.api.post('/admin/rooms', { ...body, roomNo: String(r['roomNo']).trim(), beds: String(r['bedsText'] ?? '').split(',').map((x) => x.trim()).filter(Boolean) });
    this.room.set(null); this.notify.ok(this.i18n.t('adm.saved')); await this.loadRooms();
  }
  async addBed(r: Room) {
    await this.api.post(`/admin/rooms/${r.id}/beds`, { label: this.newBed[r.id].trim() });
    this.newBed[r.id] = ''; this.notify.ok(this.i18n.t('adm.saved')); await this.loadRooms();
  }
}
