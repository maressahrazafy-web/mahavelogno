import { Injectable, inject } from '@angular/core';
import { MessageService } from 'primeng/api';

@Injectable({ providedIn: 'root' })
export class Notify {
  private readonly ms = inject(MessageService);
  ok(text: string) { this.ms.add({ severity: 'success', summary: text, life: 3500 }); }
  info(text: string) { this.ms.add({ severity: 'info', summary: text, life: 4500 }); }
  warn(text: string, detail?: string) { this.ms.add({ severity: 'warn', summary: text, detail, life: 6000 }); }
  error(text: string, detail?: string) { this.ms.add({ severity: 'error', summary: text, detail, life: 7000 }); }
}
