import './style.css';
import type { ServerMsg, Team } from '@mudrush/shared';
import { Net, serverUrl } from './net';
import { Input } from './input';
import { getQuality, type QualityName } from './quality';
import { GameAudio } from './audio';
import { Game } from './game';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const nameEl = $<HTMLInputElement>('name');
const teamEl = $<HTMLSelectElement>('team');
const qualityEl = $<HTMLSelectElement>('quality');
const teamSizeEl = $<HTMLSelectElement>('teamsize');
const sensEl = $<HTMLInputElement>('sens');
const announcerEl = $<HTMLInputElement>('announcer');
const playBtn = $<HTMLButtonElement>('play');
const status = $('lobby-status');

nameEl.value = localStorage.getItem('mud.name') ?? '';
teamEl.value = localStorage.getItem('mud.team') ?? 'auto';
qualityEl.value = localStorage.getItem('mud.quality') ?? 'medium';
teamSizeEl.value = localStorage.getItem('mud.teamsize') ?? '3';
sensEl.value = localStorage.getItem('mud.sens') ?? '1';
announcerEl.checked = localStorage.getItem('mud.announcer') !== '0';

const nextFrame = () => new Promise((r) => setTimeout(r, 30));

async function play() {
  playBtn.disabled = true;
  localStorage.setItem('mud.name', nameEl.value);
  localStorage.setItem('mud.team', teamEl.value);
  localStorage.setItem('mud.quality', qualityEl.value);
  localStorage.setItem('mud.teamsize', teamSizeEl.value);
  localStorage.setItem('mud.sens', sensEl.value);
  localStorage.setItem('mud.announcer', announcerEl.checked ? '1' : '0');
  const audio = new GameAudio();
  audio.resume();
  audio.announcer = announcerEl.checked;
  try {
    status.textContent = 'Connecting…';
    const net = await Net.connect(serverUrl());
    // Hold messages until the game is built so none are lost.
    const queue: ServerMsg[] = [];
    let welcome: Extract<ServerMsg, { t: 'welcome' }> | null = null;
    await new Promise<void>((resolve, reject) => {
      net.onMessage = (m) => {
        if (m.t === 'welcome') { welcome = m; resolve(); }
        else if (m.t === 'full') reject(new Error(m.reason));
        else queue.push(m);
      };
      net.onClose = () => reject(new Error('Connection closed'));
      const team = teamEl.value === 'auto' ? 'auto' : (Number(teamEl.value) as Team);
      net.send({ t: 'join', name: nameEl.value || 'Runner', team, teamSize: Number(teamSizeEl.value) });
    });
    const w = welcome!;
    status.textContent = 'Mowing the field…';
    await nextFrame();

    const canvas = $<HTMLCanvasElement>('game');
    const input = new Input(canvas);
    input.sensitivity = Number(sensEl.value);
    const game = new Game(canvas, getQuality(qualityEl.value as QualityName), net, input, audio, w.id, w.team);
    for (const m of queue) game.onMessage(m);
    net.onClose = () => {
      document.exitPointerLock();
      status.textContent = 'Disconnected from server. Reload to rejoin.';
      $('lobby').classList.remove('hidden');
    };
    $('lobby').classList.add('hidden');
    // Pause menu: resume, or leave the match and return to the lobby.
    $('resume').addEventListener('click', () => input.requestLock());
    $('leave').addEventListener('click', () => {
      speechSynthesis?.cancel();
      net.close();
      location.reload();
    });
    game.start();
    if (import.meta.env.DEV) (window as unknown as { __game: Game }).__game = game;
    input.requestLock();
  } catch (e) {
    status.textContent = (e as Error).message;
    playBtn.disabled = false;
  }
}

playBtn.addEventListener('click', play);
nameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') play(); });
