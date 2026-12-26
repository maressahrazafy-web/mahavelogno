/** Menu principal : chaque entrée n'apparaît que si l'utilisateur a au moins une des permissions. */
export interface NavItem { key: string; icon: string; route?: string; perms?: string[]; soon?: boolean; exact?: boolean }
export interface NavGroup { key: string; items: NavItem[] }

export const NAV: NavGroup[] = [
  { key: '', items: [{ key: 'nav.home', icon: 'pi pi-home', route: '/', exact: true }] },
  {
    key: 'nav.reception',
    items: [
      { key: 'nav.patients', icon: 'pi pi-users', route: '/patients', perms: ['patients:read'] },
      { key: 'nav.appointments', icon: 'pi pi-calendar', route: '/appointments', perms: ['appointments:read'] },
      { key: 'nav.queue', icon: 'pi pi-list-check', route: '/queue', perms: ['queue:read'] },
    ],
  },
  {
    key: 'nav.clinical',
    items: [
      { key: 'nav.consultations', icon: 'pi pi-heart', route: '/consultations', perms: ['consultations:read'] },
      { key: 'nav.lab', icon: 'pi pi-filter', route: '/lab', perms: ['lab:read'] },
      { key: 'nav.imaging', icon: 'pi pi-image', route: '/imaging', perms: ['imaging:read'] },
      { key: 'nav.hospital', icon: 'pi pi-building', route: '/hospital', perms: ['hospital:read'] },
    ],
  },
  {
    key: 'nav.pharmacy',
    items: [
      { key: 'nav.pharmacy', icon: 'pi pi-box', route: '/pharmacy', perms: ['pharmacy:read', 'pharmacy:dispense'] },
      { key: 'nav.procurement', icon: 'pi pi-truck', route: '/procurement', perms: ['pharmacy:order', 'procurement:approve', 'pharmacy:inventory'] },
      { key: 'nav.billing', icon: 'pi pi-wallet', route: '/billing', perms: ['billing:read'] },
    ],
  },
  {
    key: 'nav.admin',
    items: [
      { key: 'nav.reports', icon: 'pi pi-chart-bar', route: '/reports', perms: ['reports:clinical', 'reports:finance', 'reports:pharmacy', 'reports:own'] },
      { key: 'nav.messages', icon: 'pi pi-envelope', route: '/messages', perms: ['notifications:manage', 'admin:settings'] },
      { key: 'nav.admin', icon: 'pi pi-cog', route: '/admin', perms: ['admin:users', 'admin:settings', 'admin:roles'] },
      { key: 'nav.audit', icon: 'pi pi-shield', route: '/audit', perms: ['audit:read'] },
    ],
  },
];
