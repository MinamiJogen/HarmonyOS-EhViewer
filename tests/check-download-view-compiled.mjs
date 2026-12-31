import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Run explicitly after a successful SDK build; node --test tests/*.test.mjs
// intentionally excludes this compiler-output check. This verifies ArkUI's
// generated reactive branches, without claiming device rendering validation.
// node tests/check-download-view-compiled.mjs
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = join(projectRoot, 'entry', 'build');

function walkFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walkFiles(path) : entry.isFile() ? [path] : [];
  });
}

let files;
try {
  files = execFileSync('rg', ['--files', '--hidden', '--no-ignore', buildRoot], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024
  }).trim().split('\n');
} catch {
  files = walkFiles(buildRoot);
}
const candidates = files.filter((path) => /(?:^|[/\\])DownloadQueueView\.(?:ts|js)$/.test(path))
  .sort((left, right) => Number(right.endsWith('.ts')) - Number(left.endsWith('.ts')) ||
    statSync(right).mtimeMs - statSync(left).mtimeMs);
assert.ok(candidates.length, 'No compiled DownloadQueueView found under entry/build; build the HAP first');
const compiledPath = candidates[0];
const compiled = readFileSync(compiledPath, 'utf8');

// Generated function/object blocks contain strings and comments. Ignore their
// braces so metadata paths and compiler comments do not affect extraction.
function blockAt(source, opening) {
  assert.equal(source[opening], '{', 'Expected an opening brace');
  let depth = 0;
  let quote = '';
  let comment = '';
  for (let index = opening; index < source.length; index++) {
    const character = source[index];
    const next = source[index + 1];
    if (comment === 'line') {
      if (character === '\n') comment = '';
      continue;
    }
    if (comment === 'block') {
      if (character === '*' && next === '/') { comment = ''; index++; }
      continue;
    }
    if (quote) {
      if (character === '\\') index++;
      else if (character === quote) quote = '';
      continue;
    }
    if (character === '/' && next === '/') { comment = 'line'; index++; continue; }
    if (character === '/' && next === '*') { comment = 'block'; index++; continue; }
    if (character === '"' || character === "'" || character === '`') { quote = character; continue; }
    if (character === '{') depth++;
    if (character === '}' && --depth === 0) return source.slice(opening + 1, index);
  }
  assert.fail('Unclosed generated function/object block');
}

const initialRenderMatch = /\binitialRender\s*\(\s*\)\s*\{/.exec(compiled);
assert.ok(initialRenderMatch, 'Missing compiled initialRender()');
const initialRender = blockAt(compiled, initialRenderMatch.index + initialRenderMatch[0].lastIndexOf('{'));
const observerPattern = /this\.observeComponentCreation2\s*\(\s*\([^)]*\)\s*=>\s*\{/g;
const observers = [...initialRender.matchAll(observerPattern)]
  .map((match) => blockAt(initialRender, match.index + match[0].lastIndexOf('{')));
const modeObserver = observers.find((body) => /\bIf\.create\s*\(\s*\)/.test(body) &&
  /\bif\s*\(\s*this\.viewMode\s*===\s*DOWNLOAD_VIEW_ACTIVE\s*\)/.test(body));
assert.ok(modeObserver,
  'Download mode must be observed by an ArkUI If node, not selected inside an unobserved content callback');
assert.match(initialRender, /\bIf\.pop\s*\(\s*\)/, 'Generated download-mode If node must be closed');

const branchPattern = /this\.ifElseBranchUpdateFunction\s*\(\s*(\d+)\s*,\s*\(\s*\)\s*=>\s*\{/g;
const branches = [...modeObserver.matchAll(branchPattern)].map((match) => ({
  index: Number(match[1]),
  body: blockAt(modeObserver, match.index + match[0].lastIndexOf('{'))
}));
assert.equal(branches.length, 2, 'Download-mode If must have distinct active and downloaded branches');
assert.deepEqual(branches.map((branch) => branch.index), [0, 1]);

for (const [index, page] of ['ActivePage', 'DownloadedPage'].entries()) {
  const body = branches[index].body.replaceAll('.bind(this)', '');
  assert.deepEqual(body.match(/this\.(?:ActivePage|DownloadedPage)\(\)/g), ['this.' + page + '()']);
  assert.doesNotMatch(body, /new ContentTransition\(/, 'Only the native pager animates a page switch');
}

function compiledMethod(name, source = compiled) {
  const match = new RegExp('^\\s*(?:private\\s+)?' + name + '\\s*\\(', 'm').exec(source);
  assert.ok(match, 'Missing compiled ' + name + '()');
  const opening = source.indexOf('{', match.index);
  const signature = source.slice(match.index, opening).trimStart().replace(/^private\s+/, '');
  return signature + '{' + blockAt(source, opening) + '}';
}

// Use the same compiled module for each page, even when several build variants are cached.
const readSibling = name => readFileSync(join(dirname(compiledPath), '..', name + extname(compiledPath)), 'utf8');
const library = compiledMethod('LibrarySection', readSibling('pages/Index'));
const fine = compiledMethod('initialRender', readSibling('reader/translation/FineQueueView'));
for (const [owner, shelf, tasks] of [
  [library, 'DownloadQueueSection(DOWNLOAD_VIEW_DOWNLOADED)', 'DownloadQueueSection(DOWNLOAD_VIEW_ACTIVE)'],
  [fine, 'CompletedPage()', 'ActivePage()']
]) {
  // The ArkUI compiler can emit a source comment between "new" and the constructor.
  const start = owner.indexOf('QueuePager(this, {');
  assert.notEqual(start, -1, 'Both queues must mount the shared native pager');
  const params = blockAt(owner, owner.indexOf('{', start)).replaceAll('.bind(this)', '');
  assert.match(params, /\bactive:/);
  assert.match(params, /\bonSwitch:/);
  for (const [key, page] of [['shelf', shelf], ['tasks', tasks]]) {
    const slot = params.indexOf(key + ':');
    assert.notEqual(slot, -1, 'Missing pager slot ' + key);
    const body = blockAt(params, params.indexOf('{', slot));
    assert.ok(body.includes('this.' + page), key + ' should always render ' + page);
  }
}

const pager = compiledMethod('initialRender', readSibling('components/QueuePager')).replaceAll('.bind(this)', '');
assert.match(pager, /Swiper\.create\(this\.controller\)/);
assert.match(pager, /Swiper\.vertical\(false\)/);
assert.match(pager, /Swiper\.loop\(false\)/);
assert.match(pager, /Swiper\.indicator\(false\)/);
assert.match(pager, /Swiper\.onChange\(/);
assert.match(pager, /Swiper\.duration\(/);
assert.match(pager, /Swiper\.curve\(/);
const parts = pager.slice(pager.indexOf('Swiper.create('), pager.indexOf('Swiper.pop()')).split('Column.create(');
assert.equal(parts.length, 3, 'Each queue needs two full-size pages');
for (const [i, part] of parts.entries()) {
  const widget = i === 0 ? 'Swiper' : 'Column';
  for (const size of ['width', 'height']) {
    assert.ok(part.includes(widget + '.' + size + "('100%')"), widget + ' must fill the viewport');
  }
}
assert.match(parts[1], /this\.shelf\(\)/);
assert.match(parts[2], /this\.tasks\(\)/);

const buttonMethod = compiledMethod('TextActionButton');
const labelMethod = compiledMethod('ActionButtonLabel');
assert.match(buttonMethod, /Button\.backgroundColor\(primary\(\)/,
  'A content-area button needs a visible fill on every device');
assert.doesNotMatch(buttonMethod, /Button\.systemMaterial\(|isImmersiveMaterialSupported/,
  'Ordinary list buttons cannot depend on title-bar material support');
const toolbarMethod = compiledMethod('LibraryBar');
assert.match(toolbarMethod.replace(/\/\/[^\n]*/g, ''), /new\s+ImmersiveTitleSurface\(/,
  'The scrolling toolbar needs a native title surface for search and management controls');
assert.match(toolbarMethod, /this\.LibraryToolbar(?:\.bind\(this\))?\(\)/);
assert.match(compiledMethod('LibraryToolbar'), /Search\.systemMaterial\(IMMERSIVE_SEARCH_FIELD_MATERIAL\)/);
assert.match(compiledMethod('LibraryControls'), /Button\.systemMaterial\(/);
assert.match(buttonMethod, /Button\.enabled\(enabled\(\)\)/,
  'Bulk-button availability must resolve current state in its observed update');
assert.match(buttonMethod, /Button\.accessibilityText\(label\(\)\)/,
  'Button accessibility must resolve the current command in its observed update');
assert.match(buttonMethod, /forEachUpdateFunction\(elmtId,\s*\[label\(\)\]/,
  'Animated labels must observe their current value, not a captured primitive');
assert.match(labelMethod, /SymbolGlyph\.create\(symbol\(\)\)/,
  'Command symbol must resolve current state in its observed update');

// Execute the SDK-generated builder callbacks. Getters register their current
// observation node; a state change reruns only those observed callbacks. This
// catches the original primitive-argument freeze that method-only tests missed.
// Native rendering and animation timing remain simulated boundaries.
const nativeNodes = new Map();
let currentHost;
function nativeComponent(name) {
  return new Proxy({}, {
    get: (_target, operation) => (...values) => {
      const id = currentHost?.observing;
      if (id === undefined || operation === 'pop') return;
      const key = `${name}:${id}`;
      const node = nativeNodes.get(key) || { id, component: name, values: new Map() };
      node.values.set(operation, values);
      nativeNodes.set(key, node);
    }
  });
}
let supportsImmersion = true;
const context = {
  uiMaterial: { isImmersiveMaterialSupported: () => supportsImmersion },
  Color: { Transparent: 'transparent' },
  ButtonType: { Normal: 'normal' }, Curve: { EaseOut: 'easeOut' },
  FlexAlign: { Center: 'center' }, FontWeight: { Medium: 'medium' },
  TextAlign: { Center: 'center' }, TransitionEffect: { IDENTITY: 'identity' },
  listItemTransition: () => 'transition', Context: { animation: () => {} }
};
for (const name of ['Button', 'Stack', 'If', 'ForEach', 'Row', 'SymbolGlyph', 'Text']) {
  context[name] = nativeComponent(name);
}
const GeneratedBuilders = vm.runInNewContext(stripTypeScriptTypes(`(class {
  ${buttonMethod}
  ${labelMethod}
})`), context);
const host = new GeneratedBuilders();
currentHost = host;
host.observing = undefined;
host.nextId = 0;
host.callbacks = new Map();
host.dependencies = new Set();
host.forEachChildren = new Map();
host.labelGenerations = 0;
host.state = { label: '继续', symbol: 'play', primary: true, enabled: true };
host.observeComponentCreation2 = function (callback) {
  const id = ++this.nextId;
  this.callbacks.set(id, callback);
  this.runObserved(id, true);
};
host.runObserved = function (id, initial = false) {
  const previous = this.observing;
  this.observing = id;
  this.callbacks.get(id)?.(id, initial);
  this.observing = previous;
};
host.readState = function () {
  if (this.observing !== undefined) this.dependencies.add(this.observing);
  return this.state;
};
host.ifElseBranchUpdateFunction = (_branch, action) => action();
host.forEachUpdateFunction = function (id, values, generate, keyForValue) {
  const children = this.forEachChildren.get(id) || new Map();
  const currentKeys = new Set(values.map(keyForValue));
  for (const [key, ids] of children) {
    if (currentKeys.has(key)) continue;
    for (const childId of ids) {
      this.callbacks.delete(childId);
      this.dependencies.delete(childId);
      for (const [nodeKey, node] of nativeNodes) if (node.id === childId) nativeNodes.delete(nodeKey);
    }
    children.delete(key);
  }
  for (const value of values) {
    const key = keyForValue(value);
    if (children.has(key)) continue;
    const before = this.nextId;
    generate(value);
    children.set(key, Array.from({ length: this.nextId - before }, (_unused, index) => before + index + 1));
    this.labelGenerations++;
  }
  this.forEachChildren.set(id, children);
};
host.TextActionButton(() => host.readState().symbol, () => host.readState().label,
  () => host.readState().primary, () => {}, () => host.readState().enabled, true);
const initialButton = [...nativeNodes.values()].find((node) => node.component === 'Button');
assert.ok(initialButton);
const buttonId = initialButton.id;
for (const supported of [true, false]) {
  supportsImmersion = supported;
  for (const state of [
    { label: '暂停', symbol: 'pause', primary: false, enabled: true },
    { label: '暂停', symbol: 'pause', primary: false, enabled: true }, // Progress-only update.
    { label: '继续', symbol: 'play', primary: true, enabled: true },
    { label: '重试', symbol: 'play', primary: true, enabled: false }
  ]) {
    const previousGenerations = host.labelGenerations;
    const previousLabel = host.state.label;
    host.state = state;
    for (const id of [...host.dependencies]) if (host.callbacks.has(id)) host.runObserved(id);
    const button = [...nativeNodes.values()].find((node) => node.component === 'Button');
    const glyph = [...nativeNodes.values()].find((node) => node.component === 'SymbolGlyph');
    const text = [...nativeNodes.values()].find((node) => node.component === 'Text');
    assert.equal(button.id, buttonId, 'Command changes must retain the native Button');
    assert.equal(button.values.get('accessibilityText')[0], state.label);
    assert.equal(button.values.get('enabled')[0], state.enabled);
    const fill = button.values.get('backgroundColor')[0];
    assert.equal(button.values.get('shadow')[0].radius, 0);
    assert.notEqual(fill, context.Color.Transparent, 'Content controls cannot lose their fill on supported devices');
    if (state.primary) {
      assert.equal(fill, '#A85474', 'White primary text needs the brand background in both modes');
    } else {
      assert.ok(fill && typeof fill === 'object' && Number.isInteger(fill.id),
        'Secondary action should use the system background color resource');
    }
    assert.equal(glyph.values.get('create')[0], state.symbol);
    assert.equal(text.values.get('create')[0], state.label);
    if (state.label === previousLabel) {
      assert.equal(host.labelGenerations, previousGenerations, 'Progress must not recreate the command label');
    }
  }
}

console.log(`PASS: ${relative(projectRoot, compiledPath)}`);
console.log('Both queue views use the native horizontal pager with independent shelf and task content.');
console.log('The native search toolbar uses material and list actions retain readable fills in both device modes.');
