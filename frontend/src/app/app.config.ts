import { provideServiceWorker } from '@angular/service-worker';
import { ApplicationConfig, LOCALE_ID, isDevMode, provideBrowserGlobalErrorListeners } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import localeMg from '@angular/common/locales/mg';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { providePrimeNG } from 'primeng/config';
import { ConfirmationService, MessageService } from 'primeng/api';
import { routes } from './app.routes';
import { authInterceptor } from './core/interceptor';
import { MahavelognoPreset } from './theme';

registerLocaleData(localeFr, 'fr-MG');
registerLocaleData(localeMg, 'mg-MG');

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding(), withInMemoryScrolling({ scrollPositionRestoration: 'top' })),
    provideHttpClient(withInterceptors([authInterceptor])),
    providePrimeNG({ theme: { preset: MahavelognoPreset, options: { darkModeSelector: false, cssLayer: false } }, ripple: true }),
    MessageService,
    ConfirmationService,
    { provide: LOCALE_ID, useValue: 'fr-MG' },
    // Application installable et utilisable pendant une coupure réseau (en production uniquement)
    provideServiceWorker('ngsw-worker.js', { enabled: !isDevMode(), registrationStrategy: 'registerWhenStable:30000' }),
  ],
};
