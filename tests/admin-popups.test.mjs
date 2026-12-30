import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../src/app/admin/${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
/** What a class says in a style sheet, before any screen size changes it. */
const rule = (css, name) => css.match(new RegExp(`^\\.${name} \\{([^}]*)\\}`, 'm'))?.[1] ?? '';

test('the middle of a pop-up starts at the height of its content, so iPhones never open it empty', () => {
  for (const [css, name] of [[read('_ui/ui.module.css'), 'sheetBody'], [read('_ui/Shell.module.css'), 'searchList']]) {
    assert.match(rule(css, name), /flex: 1 1 auto;/, name);
    assert.match(rule(css, name), /overflow-y: auto;/, name);
  }
});

test('text boxes are big enough that iPhones do not zoom the page', () => {
  assert.match(read('_ui/admin.css'), /@media \(pointer: coarse\) \{ \[data-admin\] :is\(input, select, textarea\) \{ font-size: 16px !important; \} \}/);
});

test('every place that opens the install steps also has them', () => {
  const file = read('AdminInstall.tsx');
  const parts = file.split(/^export function /m).slice(1).filter((part) => part.includes('void install()'));
  assert.equal(parts.length, 2);
  for (const part of parts) assert.match(part, /<InstallDialog s=\{s\} \/>/);
});

test('pop-ups are opened in one place, which keeps them clear of the keyboard', () => {
  const opens = readdirSync(new URL('../src/app/admin/', import.meta.url), { recursive: true }).map(String).filter((path) => /\.tsx?$/.test(path) && read(path.replaceAll('\\', '/')).includes('showModal()')).map((path) => path.replaceAll('\\', '/')).sort();
  // The tour and the install steps have no text box.
  assert.deepEqual(opens, ['AdminInstall.tsx', '_ui/Tour.tsx', '_ui/dialog.ts']);
});
