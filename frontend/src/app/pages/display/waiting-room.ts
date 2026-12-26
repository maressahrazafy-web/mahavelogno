import { Component, OnDestroy, computed, signal } from '@angular/core';
import { fr } from '../../core/i18n/fr';
import { mg } from '../../core/i18n/mg';

interface Display { time: string; calling: { ticketNo: string; status: string; doctor: string; calledAt: string }[]; waitingByDoctor: { doctor: string; waiting: number }[] }

/**
 * Écran de la salle d'attente (téléviseur) : numéros seulement, jamais de nom.
 * Public, rafraîchi toutes les 5 secondes ; les textes alternent français / malgache.
 * Un nouvel appel déclenche un carillon (si le navigateur l'autorise).
 */
@Component({
  selector: 'app-waiting-room',
  template: `
  <div class="screen">
    <header>
      <div class="brand"><span class="logo"><img src="logo-mark.png" alt="" /></span>
        <div><b>Centre Médical Mahavelogno</b><small>{{ L().display.title }}</small></div></div>
      <div class="clock">{{ data()?.time ?? '--:--' }}</div>
    </header>
    <main>
      <section class="calling">
        <h2>{{ L().display.calling }}</h2>
        @for (c of data()?.calling ?? []; track c.ticketNo; let i = $index) {
          <div class="call" [class.first]="i === 0" [class.flash]="i === 0 && flash()">
            <span class="no">{{ c.ticketNo }}</span>
            <span class="go"><small>{{ L().display.pleaseGo }}</small><b>{{ c.doctor }}</b></span>
          </div>
        } @empty { <div class="none">{{ L().display.noCall }}</div> }
      </section>
      <aside>
        <h2>{{ L().display.waitingFor }}</h2>
        @for (w of data()?.waitingByDoctor ?? []; track w.doctor) {
          <div class="w"><span>{{ w.doctor }}</span><b>{{ w.waiting }}</b></div>
        }
        <div class="welcome">{{ L().display.welcome }} · Tongasoa<br><i>« Manome aina, mikarakara am-pitiavana »</i></div>
      </aside>
    </main>
    <footer>{{ L().display.noCall }}</footer>
  </div>`,
  styles: [`
    :host { display: block; height: 100vh; }
    .screen { height: 100%; display: flex; flex-direction: column; color: white; font-family: var(--font);
      background: radial-gradient(80% 60% at 0% 0%, rgba(30,123,52,.5) 0%, transparent 60%), radial-gradient(60% 50% at 100% 100%, rgba(208,18,23,.25) 0%, transparent 60%), linear-gradient(160deg, #0c2450, #050f22); }
    header { display: flex; justify-content: space-between; align-items: center; padding: 2.2vh 3vw; }
    .brand { display: flex; align-items: center; gap: 1.2vw; }
    .logo { width: 8vh; height: 8vh; border-radius: 2vh; background: white; display: grid; place-items: center; }
    .logo img { width: 82%; height: 82%; object-fit: contain; }
    .brand b { display: block; font-size: 3.2vh; letter-spacing: .05em; text-transform: uppercase; } .brand small { font-size: 2vh; color: #8fd19e; }
    .clock { font-size: 6vh; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: .03em; }
    main { flex: 1; display: grid; grid-template-columns: 2fr 1fr; gap: 2.5vw; padding: 1vh 3vw 2vh; min-height: 0; }
    h2 { color: #c7d3e6; font-size: 2.6vh; text-transform: uppercase; letter-spacing: .14em; margin-bottom: 2vh; font-weight: 600; }
    .call { display: flex; align-items: center; gap: 3vw; background: rgba(255,255,255,.08); border-radius: 2vh; padding: 2vh 2.4vw; margin-bottom: 1.6vh; border: 1px solid rgba(255,255,255,.1); }
    .call.first { background: rgba(255,255,255,.96); color: #0a1f44; padding: 3.4vh 2.6vw; }
    .call.flash { animation: flash 1s ease 3; }
    @keyframes flash { 50% { background: #8fd19e; } }
    .no { font-size: 7vh; font-weight: 800; letter-spacing: .02em; font-variant-numeric: tabular-nums; min-width: 20vw; white-space: nowrap; }
    .call.first .no { font-size: 11vh; color: #1e7b34; min-width: 26vw; }
    .go { min-width: 0; } .go small { display: block; font-size: 2.2vh; opacity: .75; } .go b { font-size: 3.6vh; white-space: nowrap; }
    .call.first .go b { font-size: 4.6vh; }
    .none { font-size: 3.4vh; color: #cfe0ec; padding: 4vh 0; }
    aside { background: rgba(255,255,255,.06); border-radius: 2vh; padding: 3vh 2vw; border: 1px solid rgba(255,255,255,.08); display: flex; flex-direction: column; }
    .w { display: flex; justify-content: space-between; font-size: 3vh; padding: 1.4vh 0; border-bottom: 1px solid rgba(255,255,255,.1); }
    .w b { font-size: 3.6vh; color: #8fd19e; }
    .welcome { margin-top: auto; font-size: 2.4vh; color: #a9c6da; }
    footer { padding: 1.6vh 3vw 2.4vh; font-size: 2.2vh; color: #a9c6da; }
    /* Écran vertical (tablette ou téléphone posé en portrait) : une seule colonne, tailles adaptées à la largeur */
    @media (orientation: portrait), (max-width: 900px) {
      main { grid-template-columns: 1fr; gap: 3vh; overflow: auto; }
      header { padding: 2vh 4vw; gap: 12px; } .brand b { font-size: 4.2vw; } .brand small { font-size: 3vw; } .clock { font-size: 8vw; }
      h2 { font-size: 3.4vw; } .no { font-size: 10vw; min-width: 28vw; } .call.first .no { font-size: 14vw; min-width: 34vw; }
      .go small { font-size: 3vw; } .go b { font-size: 4.6vw; white-space: normal; } .call.first .go b { font-size: 5.4vw; }
      main > * { min-width: 0; } .call { flex-wrap: wrap; gap: 1vh 4vw; } .call .go { flex: 1 1 100%; } .go b { overflow-wrap: anywhere; }
      .none { font-size: 4vw; } .w { font-size: 4vw; } .w b { font-size: 4.6vw; } .welcome, footer { font-size: 3.2vw; }
    }
  `],
})
export class WaitingRoom implements OnDestroy {
  readonly data = signal<Display | null>(null);
  readonly langIdx = signal(0);
  readonly flash = signal(false);
  readonly L = computed(() => (this.langIdx() % 2 === 0 ? fr : mg));
  private last = '';
  private readonly t1 = setInterval(() => void this.load(), 5000);
  private readonly t2 = setInterval(() => this.langIdx.update((i) => i + 1), 8000);

  constructor() { void this.load(); }
  ngOnDestroy() { clearInterval(this.t1); clearInterval(this.t2); }

  async load() {
    try {
      const r = await fetch('/api/v1/queue/display');
      if (!r.ok) return;
      const d = (await r.json()) as Display;
      const first = d.calling[0] ? `${d.calling[0].ticketNo}-${d.calling[0].calledAt}` : '';
      if (first && this.last && first !== this.last) { this.flash.set(true); this.chime(); setTimeout(() => this.flash.set(false), 3200); }
      this.last = first;
      this.data.set(d);
    } catch { /* l'écran réessaie au prochain cycle */ }
  }

  private chime() {
    try {
      const ctx = new AudioContext();
      [660, 880].forEach((f, i) => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.35);
        g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.35 + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.35 + 0.6);
        o.start(ctx.currentTime + i * 0.35); o.stop(ctx.currentTime + i * 0.35 + 0.65);
      });
    } catch { /* son bloqué par le navigateur */ }
  }
}
