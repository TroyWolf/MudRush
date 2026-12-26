import { TEAM_CSS, TEAM_NAMES, ITEM_BOOST, ITEM_BOMB, type PlayerInfo, type Team, type Award, type GameInfo } from '@mudrush/shared';

const $ = (id: string) => document.getElementById(id)!;
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface Marker {
  key: string;
  x: number; y: number;
  /** Off-screen markers are pinned to the edge with an arrow pointing at angle (radians, 0 = up). */
  edge: boolean;
  angle: number;
  icon: string;
  color: string;
  label: string;
  help?: boolean;
}

export interface NameTag { key: string; x: number; y: number; name: string; color: string; stuck: number; opacity: number }

export class Hud {
  myId = -1;
  myTeam: Team = 0;
  roster = new Map<number, PlayerInfo>();
  private centerTimer = 0;
  private toastTimer = 0;
  private markerEls = new Map<string, HTMLDivElement>();
  private tagEls = new Map<string, HTMLDivElement>();
  private lastCenter = '';

  show() { $('hud').classList.remove('hidden'); }

  name(id: number) { return this.roster.get(id)?.name ?? '???'; }
  teamOf(id: number): Team | -1 { return this.roster.get(id)?.team ?? -1; }
  /** Player name colored by team, HTML-escaped. */
  who(id: number) {
    if (id === this.myId) return '<b>You</b>';
    const t = this.teamOf(id);
    return `<span class="${t === 0 ? 'tr' : 'tb'}">${esc(this.name(id))}</span>`;
  }

  setScore(g: GameInfo, serverTick: number) {
    $('score-red').textContent = String(g.score[0]);
    $('score-blue').textContent = String(g.score[1]);
    const c = Math.max(0, g.clock);
    $('clock').textContent = g.overtime ? 'OT' : `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`;
    const labels: Record<string, string> = {
      waiting: 'WAITING FOR PLAYERS', countdown: 'GET READY', play: g.overtime ? 'SUDDEN DEATH' : '', celebrate: 'SCORE!', end: 'MATCH OVER',
    };
    $('phase-label').textContent = labels[g.phase] ?? '';
    void serverTick;
  }

  setFlags(g: GameInfo) {
    for (const t of [0, 1] as const) {
      const f = g.flags[t], el = $(`fs-${t}`);
      const mine = t === this.myTeam;
      let text = '', alert = false;
      if (f.state === 'home') text = 'safe at base';
      else if (f.state === 'dropped') { text = 'DROPPED!'; alert = true; }
      else text = f.carrier === this.myId ? 'YOU HAVE IT!' : `taken by ${esc(this.name(f.carrier))}`;
      if (f.state === 'carried' && mine) alert = true;
      el.innerHTML = `<span style="color:${TEAM_CSS[t]}">⚑ ${TEAM_NAMES[t]}</span> ${text}`;
      el.classList.toggle('alert', alert);
    }
  }

  feed(html: string, me = false) {
    const div = document.createElement('div');
    div.innerHTML = html;
    if (me) div.className = 'me';
    const feed = $('feed');
    feed.prepend(div);
    while (feed.children.length > 6) feed.lastChild!.remove();
    setTimeout(() => div.remove(), 7000);
  }

  /** Big center text. ms = 0 keeps it until replaced or cleared. */
  center(html: string | null, color = '#fff', ms = 2200) {
    const el = $('center');
    clearTimeout(this.centerTimer);
    if (!html) { el.innerHTML = ''; this.lastCenter = ''; return; }
    if (html !== this.lastCenter) {
      el.innerHTML = html;
      el.style.color = color;
      el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
      this.lastCenter = html;
    }
    if (ms) this.centerTimer = window.setTimeout(() => { el.innerHTML = ''; this.lastCenter = ''; }, ms);
  }

  popup(text: string, color: string) {
    const el = $('popup');
    el.textContent = text;
    el.style.color = color;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }

  toast(text: string, ms = 2600) {
    const el = $('toast');
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => { el.style.opacity = '0'; }, ms);
  }

  setTurf(side: Team | -1, carrying: boolean) {
    const el = $('turf');
    let cls: string, text: string;
    if (side === -1) { cls = 'mid'; text = 'THE CREEK'; }
    else if (side === this.myTeam && !carrying) { cls = 'home'; text = 'HOME TURF · you can tag'; }
    else if (side === this.myTeam) { cls = 'enemy'; text = 'CARRYING · anyone can tag you!'; }
    else { cls = 'enemy'; text = `${TEAM_NAMES[side].toUpperCase()} TURF · you can be tagged!`; }
    if (carrying && side !== this.myTeam) { cls = 'enemy'; text = 'CARRYING · run home!'; }
    el.className = cls;
    el.textContent = text;
    $('turf-vignette').style.opacity = cls === 'enemy' ? '1' : '0';
  }

  setStamina(v: number, tired: boolean, boost: number) {
    const bar = $('stamina-bar');
    bar.style.width = `${(boost > 0 ? 1 : v) * 100}%`;
    bar.className = boost > 0 ? 'boost' : tired ? 'tired' : '';
    $('boost-label').textContent = boost > 0 ? `BOOST ${boost.toFixed(1)}s` : '';
  }

  setItem(item: number) {
    const slot = $('item-slot');
    slot.classList.toggle('has', item !== 0);
    $('item-icon').textContent = item === ITEM_BOOST ? '⚡' : item === ITEM_BOMB ? '🟤' : '';
  }

  setStuck(sec: number) {
    const el = $('stuck-panel');
    el.classList.toggle('hidden', sec <= 0);
    $('mudscreen').style.opacity = sec > 0 ? '1' : '0';
    if (sec <= 0) return;
    $('stuck-sec').textContent = String(Math.ceil(sec));
    ($('st-ring') as unknown as SVGCircleElement).style.strokeDashoffset = String(100 - (sec / 5) * 100);
  }

  setCrosshair(cooldown: number, hot: boolean) {
    ($('cd-ring') as unknown as SVGCircleElement).style.strokeDashoffset = String(cooldown * 100);
    $('crosshair').classList.toggle('hot', hot);
  }

  setSpeedLines(amount: number, boost: boolean) {
    const el = $('speedlines');
    el.style.opacity = String(Math.min(1, amount));
    el.classList.toggle('boost', boost);
    el.style.transform = `rotate(${Math.random() * 6}deg)`;
  }

  setMarkers(list: Marker[]) {
    const root = $('markers');
    const seen = new Set<string>();
    for (const m of list) {
      seen.add(m.key);
      let el = this.markerEls.get(m.key);
      if (!el) {
        el = document.createElement('div');
        el.innerHTML = '<div class="ic"></div><div class="lb"></div><div class="ar"></div>';
        root.appendChild(el);
        this.markerEls.set(m.key, el);
      }
      el.className = 'mk' + (m.help ? ' help' : '');
      el.style.left = `${m.x}px`;
      el.style.top = `${m.y}px`;
      const ic = el.children[0] as HTMLDivElement, lb = el.children[1] as HTMLDivElement, ar = el.children[2] as HTMLDivElement;
      ic.style.background = m.color;
      if (ic.textContent !== m.icon) ic.textContent = m.icon;
      if (lb.textContent !== m.label) lb.textContent = m.label;
      ar.style.display = m.edge ? 'block' : 'none';
      ar.style.borderBottomColor = m.color;
      ar.style.transform = `translateX(-50%) rotate(${m.angle}rad) translateY(-34px)`;
    }
    for (const [k, el] of this.markerEls) if (!seen.has(k)) { el.remove(); this.markerEls.delete(k); }
  }

  setNameTags(list: NameTag[]) {
    const root = $('nametags');
    const seen = new Set<string>();
    for (const t of list) {
      seen.add(t.key);
      let el = this.tagEls.get(t.key);
      if (!el) { el = document.createElement('div'); el.className = 'nt'; root.appendChild(el); this.tagEls.set(t.key, el); }
      el.style.left = `${t.x}px`;
      el.style.top = `${t.y}px`;
      el.style.color = t.color;
      el.style.opacity = String(t.opacity);
      const html = `${esc(t.name)}${t.stuck > 0 ? `<span class="stuck">STUCK ${Math.ceil(t.stuck)}</span>` : ''}`;
      if (el.innerHTML !== html) el.innerHTML = html;
    }
    for (const [k, el] of this.tagEls) if (!seen.has(k)) { el.remove(); this.tagEls.delete(k); }
  }

  showScoreboard(show: boolean, score?: [number, number], title?: string, awards?: Award[]) {
    const el = $('scoreboard');
    el.classList.toggle('hidden', !show);
    if (!show) return;
    const list = [...this.roster.values()];
    const table = (team: Team) => {
      const rows = list.filter((p) => p.team === team).sort((a, b) => b.caps * 3 + b.tags + b.rescues - (a.caps * 3 + a.tags + a.rescues));
      return `<table class="${team === 0 ? 'red' : 'blue'}"><tr><th>#</th><th>${TEAM_NAMES[team].toUpperCase()} ${score ? score[team] : ''}</th>` +
        `<th class="n">CAPS</th><th class="n">TAGS</th><th class="n">SAVES</th></tr>` +
        rows.map((p) => `<tr class="${p.id === this.myId ? 'me' : ''}"><td>${p.num}</td><td>${esc(p.name)}${p.bot ? '<span class="bot">BOT</span>' : ''}</td><td class="n">${p.caps}</td><td class="n">${p.tags}</td><td class="n">${p.rescues}</td></tr>`).join('') +
        '</table>';
    };
    const aw = awards?.length
      ? `<div class="awards">${awards.map((a) => `<div class="award"><small>${esc(a.title.toUpperCase())}</small>${esc(this.name(a.id))} · ${a.value}</div>`).join('')}</div>`
      : '';
    el.innerHTML = `${title ? `<h2>${title}</h2>` : ''}<div class="teams">${table(0)}${table(1)}</div>${aw}` +
      (title ? '<div class="foot">Next match starts soon…</div>' : '');
  }

  setThirdPerson(on: boolean) { $('hud').classList.toggle('third', on); }
  showPause(show: boolean) { $('pause').classList.toggle('hidden', !show); }
  netinfo(text: string) { $('netinfo').textContent = text; }
}
