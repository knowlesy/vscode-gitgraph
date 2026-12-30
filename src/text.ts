// Small pieces of wording shared by the editor note, the hover and the windows.

const STEPS: [seconds: number, unit: string][] = [[31_556_952, 'year'], [2_629_746, 'month'], [604_800, 'week'], [86_400, 'day'], [3600, 'hour'], [60, 'minute']];

export const plural = (count: number, what: string): string => `${count.toLocaleString('en')} ${what}${count === 1 ? '' : 's'}`;

/** For example "3 months ago". Both times are in seconds. */
export function age(date: number, now = Date.now() / 1000): string {
  const passed = now - date;
  const [seconds, unit] = STEPS.find(([length]) => passed >= length) ?? [];
  return seconds && unit ? `${plural(Math.floor(passed / seconds), unit)} ago` : 'just now';
}

const two = (n: number): string => String(n).padStart(2, '0');

/** For example "2026-01-31 14:05", in local time. */
export function stamp(date: number): string {
  const d = new Date(date * 1000);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export const clip = (text: string, length: number): string => {
  const letters = Array.from(text);
  return letters.length > length ? `${letters.slice(0, length - 1).join('')}…` : text;
};

/** As `listed`, but in one line, for messages that can't show more. */
export const inline = (items: string[], most = 5): string =>
  `${items.slice(0, most).join(', ')}${items.length > most ? ` and ${items.length - most} more` : ''}`;

/** Up to `most` items, then how many more there are. */
export const listed = (items: string[], most = 10): string =>
  items.slice(0, most).map(item => `• ${item}`).concat(items.length > most ? [`and ${items.length - most} more`] : []).join('\n');

/** A character of no width between `](` and `$(` stops VS Code reading a link or an icon, and changes nothing that is seen. */
export const plain = (text: string): string => text.replace(/([\]$])(?=\()/g, '$1\u2060');

/** A link for a hover. A bracket in a file's name would otherwise end the link early. */
export const commandLink = (label: string, command: string, argument: unknown): string =>
  `[${label}](command:${command}?${encodeURIComponent(JSON.stringify([argument])).replace(/\(/g, '%28').replace(/\)/g, '%29')})`;
