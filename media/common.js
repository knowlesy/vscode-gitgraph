// Shared by every page. All text goes in as text, never as markup.
'use strict';
const host = acquireVsCodeApi();
const SVG = 'http://www.w3.org/2000/svg';

/** el('button', { class: 'x', text: 'Go', on: { click: go }, 'aria-label': 'Go' }, child, ...) */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) { continue; }
    if (key === 'text') { node.textContent = value; }
    else if (key === 'on') { for (const [event, run] of Object.entries(value)) { node.addEventListener(event, run); } }
    else if (key === 'context') { node.dataset.vscodeContext = JSON.stringify({ preventDefaultContextMenuItems: true, ...value }); }
    else { node.setAttribute(key, value === true ? '' : value); }
  }
  node.append(...children.filter(Boolean));
  return node;
}

function svg(tag, props, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(props)) { node.setAttribute(key, value); }
  node.append(...children);
  return node;
}

const ICONS = {
  branch: 'M4.5 5v6M4.5 5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM4.5 14a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11.5 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11.5 6c0 3-4 2.5-6.6 5',
  remote: 'M4.8 12.5h6.4a2.8 2.8 0 0 0 .5-5.5 3.8 3.8 0 0 0-7.3-.6 3.1 3.1 0 0 0 .4 6.1Z',
  tag: 'M2.5 3v4.6l6 6 5-5-6-6H3a.5.5 0 0 0-.5.4ZM5.4 5.5h.01',
  stash: 'M2.5 6.5 8 3.5l5.5 3L8 9.5l-5.5-3ZM2.5 10 8 13l5.5-3',
  pull: 'M4.5 5v6M4.5 5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM4.5 14a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11.5 14a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM11.5 11V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6',
  open: 'M9.5 2.5h4v4M13.5 2.5l-6 6M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3',
  history: 'M2.8 5.5A5.7 5.7 0 1 1 2.3 8M2.5 2.8v3h3M8 5v3.2l2.2 1.3',
  copy: 'M6 5.5h7.5v8H6zM10 5.5v-3H2.5v8H6',
  user: 'M8 8a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 8 8ZM3 13.5c.4-2.6 2.4-4 5-4s4.6 1.4 5 4',
  calendar: 'M3 4h10v9.5H3zM3 7h10M5.5 2.5V5M10.5 2.5V5',
  file: 'M4 2.5h5.5L12.5 5.5v8H4zM9.5 2.5v3h3',
  folder: 'M2 4h4.5L8 5.5h6v7.5H2z',
  label: 'M2.5 4.5h7l4 3.5-4 3.5h-7z',
  close: 'm4 4 8 8M12 4l-8 8',
  down: 'm4 6 4 4 4-4',
  up: 'm4 10 4-4 4 4',
  fetch: 'M8 2.5v7M5 7l3 3 3-3M3 13.5h10',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3',
  left: 'm10 4-4 4 4 4',
  right: 'm6 4 4 4-4 4',
};
const icon = name => svg('svg', { viewBox: '0 0 16 16', class: 'icon', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));

/** A button with an icon and a name. `quiet` hides the name, but keeps it for screen readers and the tooltip. */
const button = (name, label, run, { quiet, disabled, title, ...more } = {}) =>
  el('button', { type: 'button', class: quiet ? 'quiet' : 'plain', title: title ?? (quiet ? label : undefined), 'aria-label': quiet ? label : undefined, disabled, on: { click: run }, ...more },
    name && icon(name), !quiet && el('span', { text: label }));

const shortHash = hash => hash.slice(0, 8);
const count = (n, what) => `${n.toLocaleString('en')} ${what}${n === 1 ? '' : 's'}`;

/** A circle with initials. The colour follows the name, and is only decoration. */
function avatar(name) {
  const words = name.trim().split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]].map(w => Array.from(w)[0]) : Array.from(words[0] ?? '?').slice(0, 2);
  let sum = 0;
  for (const letter of name) { sum = (sum * 31 + letter.codePointAt(0)) >>> 0; }
  return el('span', { class: `avatar c${sum % 8}`, 'aria-hidden': 'true', text: letters.join('').toUpperCase() });
}

/** Opens VS Code's menu for an element from the keyboard or a click, as a right-click would. */
function openMenu(target) {
  const box = target.getBoundingClientRect();
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + Math.min(40, box.width / 2), clientY: box.bottom - 4 }));
}
const wantsMenu = e => e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10') || (e.key === 'm' && !e.ctrlKey && !e.metaKey && !e.altKey);
