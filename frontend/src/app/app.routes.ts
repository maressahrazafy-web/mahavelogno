import { Routes } from '@angular/router';
import { authGuard, guestGuard, permGuard } from './core/guards';
import { Shell } from './layout/shell';

export const routes: Routes = [
  { path: 'login', canActivate: [guestGuard], loadComponent: () => import('./pages/auth/login').then((m) => m.Login), title: 'Connexion · Mahavelogno' },
  { path: 'change-password', canActivate: [authGuard], loadComponent: () => import('./pages/auth/change-password').then((m) => m.ChangePassword) },
  { path: 'display', loadComponent: () => import('./pages/display/waiting-room').then((m) => m.WaitingRoom), title: 'Salle d\'attente' },
  {
    path: '', component: Shell, canActivate: [authGuard],
    children: [
      { path: '', loadComponent: () => import('./pages/dashboard/dashboard').then((m) => m.Dashboard), title: 'Mahavelogno' },
      { path: 'patients', canActivate: [permGuard], data: { perms: ['patients:read'] }, loadComponent: () => import('./pages/patients/patient-list').then((m) => m.PatientList), title: 'Patients' },
      { path: 'patients/new', canActivate: [permGuard], data: { perms: ['patients:create'] }, loadComponent: () => import('./pages/patients/patient-new').then((m) => m.PatientNew) },
      { path: 'patients/:id', canActivate: [permGuard], data: { perms: ['patients:read'] }, loadComponent: () => import('./pages/patients/patient-detail').then((m) => m.PatientDetail) },
      { path: 'appointments', canActivate: [permGuard], data: { perms: ['appointments:read'] }, loadComponent: () => import('./pages/appointments/appointments').then((m) => m.Appointments), title: 'Rendez-vous' },
      { path: 'queue', canActivate: [permGuard], data: { perms: ['queue:read'] }, loadComponent: () => import('./pages/queue/queue').then((m) => m.Queue), title: 'File d\'attente' },
      { path: 'consultations', canActivate: [permGuard], data: { perms: ['consultations:read'] }, loadComponent: () => import('./pages/consultations/workstation').then((m) => m.Workstation), title: 'Consultations' },
      { path: 'consultations/:id', canActivate: [permGuard], data: { perms: ['consultations:read'] }, loadComponent: () => import('./pages/consultations/consultation').then((m) => m.ConsultationPage), title: 'Consultation' },
      { path: 'lab', canActivate: [permGuard], data: { perms: ['lab:read'] }, loadComponent: () => import('./pages/lab/lab-list').then((m) => m.LabList), title: 'Laboratoire' },
      { path: 'lab/:id', canActivate: [permGuard], data: { perms: ['lab:read'] }, loadComponent: () => import('./pages/lab/lab-request').then((m) => m.LabRequestPage), title: 'Analyses' },
      { path: 'imaging', canActivate: [permGuard], data: { perms: ['imaging:read'] }, loadComponent: () => import('./pages/imaging/imaging-list').then((m) => m.ImagingList), title: 'Imagerie' },
      { path: 'imaging/:id', canActivate: [permGuard], data: { perms: ['imaging:read'] }, loadComponent: () => import('./pages/imaging/imaging-request').then((m) => m.ImagingRequestPage), title: 'Imagerie' },
      { path: 'pharmacy', canActivate: [permGuard], data: { perms: ['pharmacy:read', 'pharmacy:dispense'] }, loadComponent: () => import('./pages/pharmacy/pharmacy').then((m) => m.Pharmacy), title: 'Pharmacie' },
      { path: 'pharmacy/stock', canActivate: [permGuard], data: { perms: ['pharmacy:read'] }, loadComponent: () => import('./pages/pharmacy/stock').then((m) => m.Stock), title: 'Stock' },
      { path: 'pharmacy/prescriptions/:id', canActivate: [permGuard], data: { perms: ['pharmacy:read', 'pharmacy:dispense'] }, loadComponent: () => import('./pages/pharmacy/dispense').then((m) => m.DispensePage), title: 'Délivrance' },
      { path: 'pharmacy/dispensations/:id', canActivate: [permGuard], data: { perms: ['pharmacy:read', 'pharmacy:dispense'] }, loadComponent: () => import('./pages/pharmacy/dispensation').then((m) => m.DispensationPage), title: 'Délivrance' },
      { path: 'procurement', canActivate: [permGuard], data: { perms: ['pharmacy:order', 'procurement:approve', 'pharmacy:inventory'] }, loadComponent: () => import('./pages/procurement/procurement').then((m) => m.Procurement), title: 'Approvisionnement' },
      { path: 'procurement/orders/:id', canActivate: [permGuard], data: { perms: ['pharmacy:order', 'procurement:approve'] }, loadComponent: () => import('./pages/procurement/order').then((m) => m.OrderPage), title: 'Commande' },
      { path: 'procurement/inventories/:id', canActivate: [permGuard], data: { perms: ['pharmacy:inventory', 'pharmacy:order'] }, loadComponent: () => import('./pages/procurement/inventory').then((m) => m.InventoryPage), title: 'Inventaire' },
      { path: 'billing', canActivate: [permGuard], data: { perms: ['billing:read'] }, loadComponent: () => import('./pages/billing/billing').then((m) => m.Billing), title: 'Caisse' },
      { path: 'billing/invoices/:id', canActivate: [permGuard], data: { perms: ['billing:read'] }, loadComponent: () => import('./pages/billing/invoice').then((m) => m.InvoicePage), title: 'Facture' },
      { path: 'hospital', canActivate: [permGuard], data: { perms: ['hospital:read'] }, loadComponent: () => import('./pages/hospital/hospital').then((m) => m.Hospital), title: 'Hospitalisation' },
      { path: 'hospital/stays/:id', canActivate: [permGuard], data: { perms: ['hospital:read'] }, loadComponent: () => import('./pages/hospital/stay').then((m) => m.StayPage), title: 'Séjour' },
      { path: 'reports', canActivate: [permGuard], data: { perms: ['reports:clinical', 'reports:finance', 'reports:pharmacy', 'reports:own'] }, loadComponent: () => import('./pages/reports/reports').then((m) => m.Reports), title: "Rapports" },
      { path: 'messages', canActivate: [permGuard], data: { perms: ['notifications:manage', 'admin:settings'] }, loadComponent: () => import('./pages/messages/messages').then((m) => m.Messages), title: "Messages" },
      { path: 'admin', canActivate: [permGuard], data: { perms: ['admin:users', 'admin:roles', 'admin:settings'] }, loadComponent: () => import('./pages/admin/admin').then((m) => m.Admin), title: "Administration" },
      { path: 'audit', canActivate: [permGuard], data: { perms: ['audit:read'] }, loadComponent: () => import('./pages/audit/audit').then((m) => m.Audit), title: "Journal d'audit" },
      { path: 'account/security', loadComponent: () => import('./pages/account/security').then((m) => m.Security), title: 'Sécurité' },
      { path: 'forbidden', loadComponent: () => import('./pages/errors').then((m) => m.Forbidden) },
      { path: '**', loadComponent: () => import('./pages/errors').then((m) => m.NotFound) },
    ],
  },
];
