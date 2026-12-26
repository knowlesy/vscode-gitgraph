// Builds a small made-up repository to try the extension on: node examples/make-demo.mjs [folder]
// Its only remote is a second folder next to it, so nothing here ever uses the network.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), 'demo'));
const remote = `${root}-remote.git`;
if (existsSync(root) && !existsSync(join(root, '.git', 'made-by-demo'))) { throw new Error(`${root} exists and wasn't made by this script, so it was left alone.`); }
[root, remote].forEach(folder => rmSync(folder, { recursive: true, force: true }));

const PEOPLE = {
  ada: ['Ada Marsh', 'ada@example.com'], ben: ['Ben Okoro', 'ben@example.com'], chloe: ['Chloe Tan', 'chloe@example.com'],
  dev: ['Dev Patel', 'dev@example.com'], elin: ['Elin Berg', 'elin@example.com'],
};
// Stretches the hours between commits, so that the history covers about ten weeks and ends today.
const SPREAD = 3600 * 4.35;
let who = 'ada', clock = Math.floor(Date.now() / 1000) - 74 * 86400;
const git = (...args) => {
  const [name, email] = PEOPLE[who], date = `${clock} +0000`;
  return execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date },
  }).trim();
};
const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
const commit = (author, hours, message, files) => {
  who = author;
  clock += Math.round(hours * SPREAD);
  for (const [file, text] of Object.entries(files)) { write(file, text); }
  git('add', '-A');
  git('commit', '-q', '-m', message);
};
const branch = (name, from = 'main') => git('checkout', '-q', '-b', name, from);
const merge = (author, hours, number, from, body = '') => {
  who = author;
  clock += Math.round(hours * SPREAD);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${number} from ${author}/${from}\n\n${body}`, from);
};

// One file that grows through many versions, so that its history is worth looking at.
const tides = ({ name = 'nextTide', limit = 10, station = false, cache = false, zone = false, typed = false, sorted = false, rounded = false }) => [
  "import { readTable } from './table';",
  cache && "import { remember } from './cache';",
  '',
  typed && 'export interface Tide { time: Date; height: number; kind: \'high\' | \'low\' }',
  typed && '',
  `/** The next tides${station ? ' at a station' : ''}, soonest first. */`,
  `export async function ${name}(${station ? 'station: string, ' : ''}from = new Date())${typed ? ': Promise<Tide[]>' : ''} {`,
  cache ? `  const table = await remember(${station ? 'station' : "'default'"}, () => readTable(${station ? 'station' : ''}));` : `  const table = await readTable(${station ? 'station' : ''});`,
  '  const later = table.filter(tide => tide.time > from);',
  sorted && '  later.sort((a, b) => a.time.getTime() - b.time.getTime());',
  `  return later.slice(0, ${limit})${rounded ? '.map(round)' : ''};`,
  '}',
  rounded && '',
  rounded && '/** Heights are only known to the nearest five centimetres. */',
  rounded && `const round = (tide${typed ? ': Tide' : ''}) => ({ ...tide, height: Math.round(tide.height * 20) / 20 });`,
  '',
  '/** For example "High tide at 14:05, 3.2 m". */',
  `export function describe(tide${typed ? ': Tide' : ''}) {`,
  `  const time = tide.time.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit'${zone ? ", timeZone: 'Europe/London'" : ''} });`,
  "  const kind = tide.kind === 'high' ? 'High' : 'Low';",
  `  return \`\${kind} tide at \${time}, \${tide.height${rounded ? '.toFixed(2)' : ''}} m\`;`,
  '}',
  '',
].filter(line => line !== false).join('\n');
const readme = (...extra) => ['# Tide Times', '', 'Shows the next tides for a harbour.', ...extra, ''].join('\n');

mkdirSync(root, { recursive: true });
git('init', '-q', '-b', 'main');
writeFileSync(join(root, '.git', 'made-by-demo'), '');
git('config', 'user.name', 'Ada Marsh');
git('config', 'user.email', 'ada@example.com');
git('config', 'commit.gpgSign', 'false');

commit('ada', 0, 'Start the project', { 'README.md': readme(), '.gitignore': 'node_modules/\n' });
commit('ada', 5, 'Read a tide table', { 'lib/table.ts': "export async function readTable() {\n  return [];\n}\n" });
commit('ben', 20, 'List the next tides', { 'lib/tide.ts': tides({}) });
branch('station-picker');
commit('chloe', 9, 'Look up tides by station', { 'lib/tide.ts': tides({ station: true }), 'lib/table.ts': "export async function readTable(station: string) {\n  return import(`../data/${station}.json`);\n}\n" });
commit('chloe', 4, 'Add three harbours', { 'data/whitby.json': '[]\n', 'data/oban.json': '[]\n', 'data/fowey.json': '[]\n' });
git('checkout', '-q', 'main');
commit('ben', 14, 'Explain how to run it', { 'README.md': readme('', 'Run `npm start`.') });
merge('chloe', 6, 3, 'station-picker', 'Tides were the same for every harbour.');
git('tag', '-a', 'v0.1.0', '-m', 'First release');
branch('sort-tides');
commit('dev', 30, 'Sort tides by time', { 'lib/tide.ts': tides({ station: true, sorted: true }) });
commit('dev', 3, 'Test the order of tides', { 'test/tide.test.ts': "test('soonest first', () => {});\n" });
branch('dark-theme');
commit('elin', 22, 'Add a dark theme', { 'styles/theme.css': ':root { color-scheme: light dark; }\n' });
git('checkout', '-q', 'main');
commit('ada', 8, 'Show times in the harbour\'s time zone (#5)', { 'lib/tide.ts': tides({ station: true, zone: true }) });
merge('dev', 12, 6, 'sort-tides', 'Some tables are not in order.');
git('checkout', '-q', 'dark-theme');
commit('elin', 7, 'Raise the contrast of low tides', { 'styles/theme.css': ':root { color-scheme: light dark; }\n.low { color: #6cb2ff; }\n' });
merge('elin', 16, 7, 'dark-theme');
who = 'ben'; git('mv', 'lib/tide.ts', 'src-tides.tmp'); mkdirSync(join(root, 'src'), { recursive: true }); git('mv', 'src-tides.tmp', 'src/tides.ts'); git('mv', 'lib/table.ts', 'src/table.ts');
commit('ben', 20, 'Move the code to src (#8)', {});
git('tag', 'v0.2.0');
branch('offline');
commit('ada', 26, 'Remember tables that were already read', { 'src/tides.ts': tides({ station: true, sorted: true, zone: true, cache: true }), 'src/cache.ts': 'const seen = new Map();\n' });
branch('tide-types', 'main');
commit('chloe', 11, 'Describe a tide with a type', { 'src/tides.ts': tides({ station: true, sorted: true, zone: true, typed: true }) });
git('checkout', '-q', 'offline');
commit('ada', 8, 'Forget a table after a day', { 'src/cache.ts': 'const DAY = 86_400_000;\nconst seen = new Map();\n' });
commit('dev', 5, 'Work without a connection', { 'src/offline.ts': "export const online = () => navigator.onLine;\n" });
merge('ada', 9, 11, 'offline', 'Harbours often have no signal.');
git('checkout', '-q', 'tide-types');
clock += 4000; who = 'chloe';
try { git('merge', '-q', '--no-edit', 'main'); } catch { write('src/tides.ts', tides({ station: true, sorted: true, zone: true, cache: true, typed: true })); git('add', '-A'); git('commit', '-q', '--no-edit'); }
merge('chloe', 7, 12, 'tide-types');
branch('alerts');
commit('elin', 15, 'Sketch storm alerts', { 'src/alerts.ts': 'export const ALERT_HEIGHT = 5.5;\n' });
git('checkout', '-q', 'main');
commit('ben', 13, 'Show fewer tides at once (#13)', { 'src/tides.ts': tides({ station: true, sorted: true, zone: true, cache: true, typed: true, limit: 6 }) });
git('tag', '-a', 'v1.0.0', '-m', 'Ready for harbours');
branch('hotfix/round-heights', 'v1.0.0');
commit('dev', 6, 'Round heights to five centimetres', { 'src/tides.ts': tides({ station: true, sorted: true, zone: true, cache: true, typed: true, limit: 6, rounded: true }) });
merge('dev', 2, 15, 'hotfix/round-heights', 'Gauges are not more precise than this.');
git('tag', 'v1.0.1');
git('checkout', '-q', 'alerts');
commit('elin', 20, 'Warn before a very high tide', { 'src/alerts.ts': "export const ALERT_HEIGHT = 5.5;\nexport const isHigh = (height: number) => height >= ALERT_HEIGHT;\n" });
commit('chloe', 18, 'Say how long an alert lasts', { 'src/alerts.ts': "export const ALERT_HEIGHT = 5.5;\nexport const ALERT_HOURS = 3;\nexport const isHigh = (height: number) => height >= ALERT_HEIGHT;\n" });
git('checkout', '-q', 'main');
commit('ada', 21, 'Add a map of harbours (#16)', { 'src/map.ts': 'export const ZOOM = 9;\n' });
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
git('remote', 'add', 'origin', remote);
git('push', '-q', '-u', 'origin', 'main', 'alerts', 'offline', '--tags');
git('remote', 'set-head', 'origin', 'main');
branch('map-search');
commit('ben', 9, 'Search the map by name', { 'src/map.ts': "export const ZOOM = 9;\nexport const find = (name: string) => name.trim().toLowerCase();\n" });
commit('ben', 26, 'Centre the map on the result', { 'src/map.ts': "export const ZOOM = 11;\nexport const find = (name: string) => name.trim().toLowerCase();\nexport const centre = { lat: 54.5, lon: -0.6 };\n" });
git('checkout', '-q', 'main');
commit('chloe', 7, 'Rename nextTide to nextTides (#18)', { 'src/tides.ts': tides({ name: 'nextTides', station: true, sorted: true, zone: true, cache: true, typed: true, limit: 6, rounded: true }) });
who = 'ada'; clock += 3000;
write('README.md', readme('', 'Run `npm start`, then open the page it prints.'));
git('stash', 'push', '-q', '-m', 'Better instructions');
commit('ada', 5, 'Show eight tides again', { 'src/tides.ts': tides({ name: 'nextTides', station: true, sorted: true, zone: true, cache: true, typed: true, limit: 8, rounded: true }) });
write('src/map.ts', 'export const ZOOM = 10;\n');
write('notes.md', 'Ask the harbour office about winter times.\n');
console.log(`Made ${root}, with ${git('rev-list', '--all', '--count')} commits.`);
