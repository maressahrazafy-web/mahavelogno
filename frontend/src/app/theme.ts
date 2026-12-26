import { definePreset, palette } from '@primeuix/themes';
import Aura from '@primeuix/themes/aura';

/**
 * Charte du Centre Médical Mahavelogno, tirée du logo (cahier des charges § 11) :
 * vert médical (couleur principale), bleu marine (structure), rouge (alertes).
 */
export const BRAND = '#1E7B34';
export const NAVY = '#0A1F44';
export const ALERT = '#D01217';

export const MahavelognoPreset = definePreset(Aura, {
  primitive: { borderRadius: { none: '0', xs: '3px', sm: '6px', md: '10px', lg: '14px', xl: '18px' } },
  semantic: {
    primary: palette(BRAND),
    focusRing: { width: '2px', style: 'solid', color: '{primary.400}', offset: '2px' },
    colorScheme: {
      light: {
        surface: {
          0: '#ffffff', 50: '#f6f8f7', 100: '#eef2f0', 200: '#e1e7e4', 300: '#c9d3cf', 400: '#93a29c',
          500: '#64756f', 600: '#485953', 700: '#354540', 800: '#22302c', 900: '#141e1b', 950: '#0a120f',
        },
      },
    },
  },
});
