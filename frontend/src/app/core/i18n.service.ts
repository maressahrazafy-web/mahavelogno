import { Injectable, Pipe, PipeTransform, computed, effect, inject, signal } from '@angular/core';
import { PrimeNG } from 'primeng/config';
import { fr, type Dict } from './i18n/fr';
import { mg } from './i18n/mg';

export type Lang = 'fr' | 'mg';
const DICTS: Record<Lang, Dict> = { fr: fr as unknown as Dict, mg };
const KEY = 'mhv.lang';

/** Traduction des composants PrimeNG (calendrier, tableaux, filtres). */
const PRIME: Record<Lang, Record<string, unknown>> = {
  fr: {
    dayNames: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'], dayNamesShort: ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'],
    dayNamesMin: ['D', 'L', 'M', 'M', 'J', 'V', 'S'], monthNames: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
    monthNamesShort: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'], today: 'Aujourd\'hui', clear: 'Effacer',
    firstDayOfWeek: 1, dateFormat: 'dd/mm/yy', weak: 'Faible', medium: 'Moyen', strong: 'Fort', passwordPrompt: 'Saisissez un mot de passe',
    emptyMessage: 'Aucun résultat', emptyFilterMessage: 'Aucun résultat', emptySearchMessage: 'Aucun résultat', searchMessage: '{0} résultat(s)', selectionMessage: '{0} élément(s) choisi(s)', emptySelectionMessage: 'Aucun élément choisi', noFilter: 'Sans filtre', accept: 'Oui', reject: 'Non', choose: 'Choisir', upload: 'Envoyer', cancel: 'Annuler',
  },
  mg: {
    dayNames: ['alahady', 'alatsinainy', 'talata', 'alarobia', 'alakamisy', 'zoma', 'sabotsy'], dayNamesShort: ['alah', 'alats', 'tal', 'alar', 'alak', 'zom', 'sab'],
    dayNamesMin: ['Al', 'At', 'Ta', 'Ar', 'Ak', 'Zo', 'Sa'], monthNames: ['janoary', 'febroary', 'martsa', 'aprily', 'mey', 'jona', 'jolay', 'aogositra', 'septambra', 'oktobra', 'novambra', 'desambra'],
    monthNamesShort: ['jan', 'feb', 'mar', 'apr', 'mey', 'jon', 'jol', 'aog', 'sep', 'okt', 'nov', 'des'], today: 'Androany', clear: 'Fafana',
    firstDayOfWeek: 1, dateFormat: 'dd/mm/yy', weak: 'Malemy', medium: 'Antonony', strong: 'Matanjaka', passwordPrompt: 'Ampidiro ny teny miafina',
    emptyMessage: 'Tsy misy valiny', emptyFilterMessage: 'Tsy misy valiny', emptySearchMessage: 'Tsy misy valiny', searchMessage: 'Valiny {0}', selectionMessage: '{0} voafidy', emptySelectionMessage: 'Tsy misy voafidy', noFilter: 'Tsy misy sivana', accept: 'Eny', reject: 'Tsia', choose: 'Mifidiana', upload: 'Alefa', cancel: 'Aoka ihany',
  },
};

@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly prime = inject(PrimeNG);
  readonly lang = signal<Lang>((localStorage.getItem(KEY) as Lang) === 'mg' ? 'mg' : 'fr');
  readonly dict = computed(() => DICTS[this.lang()]);
  /** Code de langue pour les formats (dates, nombres). */
  readonly locale = computed(() => (this.lang() === 'mg' ? 'mg-MG' : 'fr-MG'));

  constructor() {
    effect(() => {
      const l = this.lang();
      localStorage.setItem(KEY, l);
      document.documentElement.lang = l;
      this.prime.setTranslation(PRIME[l]);
    });
  }

  set(l: Lang) { this.lang.set(l); }
  toggle() { this.lang.update((l) => (l === 'fr' ? 'mg' : 'fr')); }

  /** t('patient.title') ; paramètres : t('auth.recoveryLeft', { n: 3 }). Clé inconnue : affichée telle quelle. */
  t(key: string, params?: Record<string, string | number>): string {
    let v: unknown = this.dict();
    for (const part of key.split('.')) v = (v as Record<string, unknown> | undefined)?.[part];
    let s = typeof v === 'string' ? v : key;
    if (params) for (const [k, p] of Object.entries(params)) s = s.replace(`{${k}}`, String(p));
    return s;
  }
}

/** {{ 'patient.title' | t }} — se met à jour quand la langue change. */
@Pipe({ name: 't', pure: false })
export class TPipe implements PipeTransform {
  private readonly i18n = inject(I18n);
  transform(key: string, params?: Record<string, string | number>): string {
    this.i18n.lang();
    return this.i18n.t(key, params);
  }
}
