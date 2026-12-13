/**
 * The in-game overlay page: draws what the main process sends. Text only
 * (textContent), so a song title can never become markup.
 */
import { OVERLAY_CORNERS, type OverlayRow, type OverlayView } from '../shared/overlay';

declare global {
  interface Window {
    deismOverlay: { onUpdate(cb: (view: unknown) => void): void };
  }
}

const $ = (id: string) => document.getElementById(id)!;

function rowEls(r: OverlayRow): HTMLElement[] {
  const label = document.createElement('span');
  label.className = `ov-label ov-row-${r.id}`;
  label.textContent = r.label;
  const val = document.createElement('span');
  val.className = `ov-val ov-row-${r.id}${r.level === 'ok' ? '' : ` ${r.level}`}`;
  val.dataset.row = r.id;
  val.textContent = r.value;
  if (r.extra) {
    const s = document.createElement('small');
    s.textContent = r.extra;
    val.append(s);
  }
  return [label, val];
}

function draw(v: OverlayView): void {
  document.body.className = OVERLAY_CORNERS.includes(v.corner) ? v.corner : 'top-left';
  if (/^rgb\(\d{1,3} \d{1,3} \d{1,3}\)$/.test(v.accent)) document.body.style.setProperty('--accent', v.accent);
  $('ov-game').textContent = v.game ?? '';
  $('ov-rows').replaceChildren(...v.rows.flatMap(rowEls));
  const note = $('ov-note');
  note.textContent = v.note ?? '';
  note.hidden = !v.note;
  $('ov').hidden = !v.rows.length && !v.note && !v.game;
}

window.deismOverlay.onUpdate((v) => {
  if (v && typeof v === 'object' && Array.isArray((v as OverlayView).rows)) draw(v as OverlayView);
});
