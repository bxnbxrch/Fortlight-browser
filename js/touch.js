// Touch controls for phones and tablets: left stick to move, drag anywhere else to look, on-screen buttons.
import { G } from './config.js';
import * as Game from './game.js';
import * as UI from './ui.js';

export const isTouch = (window.matchMedia && matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window;
const LOOK_GAIN = 4.2; // touch drags need much more turn per pixel than a mouse
const I = Game.input;

let root, stickBase, stickKnob, btnUse;
const stick = { id: null, cx: 0, cy: 0 };
const looks = new Map(); // touch id -> last x/y for look drags

const BUTTONS = [
  // id, label, area, behaviour
  ['t_fire', 'FIRE', 'fire', 'hold'],
  ['t_fire2', 'FIRE', 'fire2', 'hold'],
  ['t_aim', 'AIM', 'aim', 'toggle'],
  ['t_jump', 'JUMP', 'jump', 'key:Space'],
  ['t_reload', 'R', 'reload', 'key:KeyR'],
  ['t_use', 'E', 'use', 'key:KeyE'],
  ['t_wall', 'WALL', 'wall', 'key:KeyQ'],
  ['t_floor', 'FLOOR', 'floor', 'key:KeyC'],
  ['t_ramp', 'RAMP', 'ramp', 'key:KeyV'],
  ['t_cone', 'CONE', 'cone', 'key:KeyG'],
  ['t_mat', 'MAT', 'mat', 'key:KeyB'],
  ['t_edit', 'EDIT', 'edit', 'key:KeyF'],
  ['t_emote', 'WAVE', 'emote', 'key:KeyT'],
  ['t_map', 'MAP', 'map', 'map'],
];

export function initTouch() {
  if (!isTouch) return;
  document.body.classList.add('touch');
  root = document.createElement('div');
  root.id = 'touch';
  root.className = 'hidden';
  root.innerHTML = `<div id="t_stick"><div id="t_knob"></div></div>` +
    BUTTONS.map(([id, label, area]) => `<button id="${id}" class="tbtn a_${area}">${label}</button>`).join('') +
    `<div id="t_rotate">Turn your phone sideways to play</div>`;
  document.body.appendChild(root);
  stickBase = document.getElementById('t_stick');
  stickKnob = document.getElementById('t_knob');
  btnUse = document.getElementById('t_use');

  for (const [id, , , mode] of BUTTONS) {
    const el = document.getElementById(id);
    el.addEventListener('touchstart', (e) => {
      e.preventDefault(); e.stopPropagation();
      const t = e.changedTouches[0];
      if (mode === 'hold') {
        I.lmb = true; I.lmbPressed = true;
        // the fire buttons also steer, so you can shoot and aim with one thumb
        looks.set(t.identifier, { x: t.clientX, y: t.clientY, btn: el });
      } else if (mode === 'toggle') { I.rmb = !I.rmb; el.classList.toggle('on', I.rmb); }
      else if (mode === 'map') UI.toggleMap();
      else I.pressed.add(mode.slice(4));
      el.classList.add('down');
    }, { passive: false });
    const up = (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        const l = looks.get(t.identifier);
        if (l && l.btn === el) { looks.delete(t.identifier); I.lmb = false; }
      }
      if (mode !== 'toggle') el.classList.remove('down');
    };
    el.addEventListener('touchend', up, { passive: false });
    el.addEventListener('touchcancel', up, { passive: false });
  }

  // tap a hotbar slot to switch to it
  document.getElementById('hotbar').addEventListener('touchstart', (e) => {
    const slot = e.target.closest('.slot');
    if (!slot) return;
    e.preventDefault(); e.stopPropagation();
    Game.selectSlot([...slot.parentNode.children].indexOf(slot));
  }, { passive: false });

  // stick on the left third of the screen, look drag everywhere else
  const canvasLayer = document.getElementById('game');
  const start = (e) => {
    if (!G.match || !G.match.running) return;
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (stick.id === null && t.clientX < innerWidth * 0.38 && t.clientY > innerHeight * 0.3) {
        stick.id = t.identifier; stick.cx = t.clientX; stick.cy = t.clientY;
        stickBase.style.left = t.clientX + 'px'; stickBase.style.top = t.clientY + 'px';
        stickBase.classList.add('active');
      } else looks.set(t.identifier, { x: t.clientX, y: t.clientY });
    }
  };
  const move = (e) => {
    if (!G.match || !G.match.running) return;
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === stick.id) {
        const R = 55;
        let dx = t.clientX - stick.cx, dy = t.clientY - stick.cy;
        const d = Math.hypot(dx, dy);
        if (d > R) { dx = dx / d * R; dy = dy / d * R; }
        stickKnob.style.transform = `translate(${dx}px, ${dy}px)`;
        I.ax = dx / R; I.ay = -dy / R;
        I.sprint = d > R * 1.25 && -dy > Math.abs(dx); // push past the rim to sprint
      } else {
        const l = looks.get(t.identifier);
        if (!l) continue;
        Game.onMouseMove((t.clientX - l.x) * LOOK_GAIN * 0.5, (t.clientY - l.y) * LOOK_GAIN * 0.5);
        l.x = t.clientX; l.y = t.clientY;
      }
    }
  };
  const end = (e) => {
    for (const t of e.changedTouches) {
      if (t.identifier === stick.id) {
        stick.id = null; I.ax = I.ay = 0; I.sprint = false;
        stickKnob.style.transform = ''; stickBase.classList.remove('active');
        stickBase.style.left = stickBase.style.top = '';
      }
      const l = looks.get(t.identifier);
      if (l) { looks.delete(t.identifier); if (l.btn) I.lmb = false; }
    }
  };
  // move/end listen on window so a thumb sliding off a button still tracks
  canvasLayer.addEventListener('touchstart', start, { passive: false });
  addEventListener('touchmove', move, { passive: false });
  addEventListener('touchend', end);
  addEventListener('touchcancel', end);
}

// Ask for fullscreen + landscape when a match starts (must run inside a tap).
export function enterMobileMode() {
  if (!isTouch) return;
  const el = document.documentElement;
  const fs = el.requestFullscreen || el.webkitRequestFullscreen;
  try { const p = fs && fs.call(el); if (p && p.catch) p.catch(() => {}); } catch { /* iOS Safari has no fullscreen */ }
  try { screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {}); } catch { /* ignore */ }
}

export function updateTouch() {
  if (!root) return;
  const show = G.match && G.match.running && !G.match.over && document.getElementById('endScreen').classList.contains('hidden');
  root.classList.toggle('hidden', !show);
  if (!show) return;
  const P = G.player;
  btnUse.classList.toggle('hidden', !G.interact);
  btnUse.textContent = G.interact && G.interact.chest ? 'OPEN' : 'GRAB';
  for (const k of ['wall', 'floor', 'ramp', 'cone']) document.getElementById('t_' + k).classList.toggle('on', P.build === k);
  document.getElementById('t_fire').textContent = P.build ? 'PLACE' : 'FIRE';
  document.getElementById('t_rotate').classList.toggle('hidden', innerWidth >= innerHeight);
  if (!I.rmb) document.getElementById('t_aim').classList.remove('on');
}
