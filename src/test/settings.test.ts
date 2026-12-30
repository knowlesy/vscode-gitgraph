// The defaults in code must be the ones package.json shows in Settings. VS Code is stood in for.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';

type Loader = (request: string, ...rest: unknown[]) => unknown;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const modules = require('node:module') as { _load: Loader };
interface Setting { default: Record<string, boolean>; properties: Record<string, { default: boolean }> }

test('the parts shown in the line note and hover have the same defaults in both places', () => {
  const load = modules._load;
  modules._load = (request, ...rest) => (request === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (_: string, fallback: unknown) => fallback }) } } : load(request, ...rest));
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { settings } = require('../ui/settings') as typeof import('../ui/settings');
    const all = JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')).contributes.configuration;
    const declared: Record<string, Setting> = Object.assign({}, ...[all].flat().map((section: { properties: object }) => section.properties));
    for (const [name, used] of [['lineNoteShows', settings.lineNoteShows()], ['hoverShows', settings.hoverShows()]] as const) {
      const { default: whole, properties } = declared[`ggraph.blame.${name}`];
      assert.deepEqual(whole, used, name);
      assert.deepEqual(Object.fromEntries(Object.entries(properties).map(([key, part]) => [key, part.default])), used, name);
    }
    assert.deepEqual(settings.hoverShows(), { commit: false, author: true, date: true, message: false, pullRequest: true, links: true });
  } finally { modules._load = load; }
});
