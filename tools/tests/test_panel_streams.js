// Unit checks for the Streams card's pure helpers in VSCView/wwwroot/panel/panel.js, without a browser.
// Each helper is cut out of panel.js by name and run with the state it reads passed in, so the test runs the
// shipped code, not a copy. Usage: node tools/tests/test_panel_streams.js   (Node 16+, no packages)
'use strict';
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'VSCView', 'wwwroot', 'panel', 'panel.js'), 'utf8');
const failures = [];
function check(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (!ok && detail !== undefined ? '  -- ' + JSON.stringify(detail) : ''));
  if (!ok) failures.push(name);
}

// The source of `function <name>(...) {...}` in panel.js (brace-matched; the helpers hold no braces in strings).
function cut(name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('panel.js has no function ' + name);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('unbalanced ' + name);
}
// Builds the helper with the named free variables bound to the given values.
function load(name, env) {
  const names = Object.keys(env);
  return new Function(...names, cut(name) + '\nreturn ' + name + ';')(...names.map(n => env[n]));
}

// ---------------------------------------------------------------- scopeKeys (review sol-t3-ps3-r1, finding 1)
function scope(streams, seen) {
  const streamPref = key => (streams.saved.prefs || {})[key] || {};
  return load('scopeKeys', { streams, seenKeys: new Set(seen || []), streamPref });
}
const T = (key, active) => ({ key, kind: key === 'main' ? 'main' : key.split(':')[0], name: key, active });
{
  // Main was LIVE at the last refresh and has since stopped: Start all still asks for it.
  const s = { targets: [T('main', true), T('aitum:Kick', false), T('mrtmp:1001', null)], saved: { prefs: {}, combos: {} } };
  const k = scope(s)('start', 'all');
  check('Start all keeps a stream that last showed as live', k.includes('main') && k.length === 3, k);
  s.saved.prefs = { main: { Type: 'Twitch' }, 'aitum:Kick': { Type: 'Twitch' } };
  const t = scope(s)('start', 'type:Twitch');
  check('Start by type keeps a stream that last showed as live', t.length === 2 && t.includes('main'), t);
}
{
  // A combination keeps its saved keys, even ones the last refresh didn't list (a renamed Aitum output).
  const s = { targets: [T('main', true)], saved: { prefs: {}, combos: { Weekend: ['main', 'aitum:Old name'], Gone: ['aitum:Old name'] } } };
  const f = scope(s);
  const w = f('stop', 'combo:Weekend');
  check('a combination stop sends every saved key', w.length === 2 && w.includes('aitum:Old name'), w);
  check('a combination start sends every saved key too', f('start', 'combo:Weekend').length === 2, f('start', 'combo:Weekend'));
  const g = f('stop', 'combo:Gone');
  check('a combination with only missing keys is not empty', g.length === 1 && g[0] === 'aitum:Old name', g);
  check('an unknown combination name gives nothing', f('stop', 'combo:Nope').length === 0);
  check('an inherited name is not a combination', f('stop', 'combo:constructor').length === 0 && f('stop', 'combo:toString').length === 0);
}
{
  // A refresh that missed a plugin can't shrink Stop all or Stop by type.
  const s = { targets: [T('main', true)], saved: { prefs: { 'aitum:Kick': { Type: 'Kick' }, main: { Type: 'Twitch' } }, combos: {} } };
  const f = scope(s, ['main', 'aitum:Kick', 'mrtmp:1001']);
  const all = f('stop', 'all');
  check('Stop all covers every stream seen on this connection', all.length === 3 && all.includes('aitum:Kick') && all.includes('mrtmp:1001'), all);
  const kick = f('stop', 'type:Kick');
  check('Stop by type covers a typed stream the last refresh missed', kick.length === 1 && kick[0] === 'aitum:Kick', kick);
  check('Start all sends what is listed now', JSON.stringify(f('start', 'all')) === '["main"]', f('start', 'all'));
}

// ---------------------------------------------------------------- renderStreams while typing (finding: forced redraw)
{
  function el(extra) {
    const e = { _html: null, className: '', textContent: '', dataset: {}, children: [], contains: () => false };
    Object.defineProperty(e, 'innerHTML', { get() { return this._html || ''; }, set(v) { this._html = v; } });
    return Object.assign(e, extra);
  }
  const input = el({ type: 'text', value: 'Week' });
  const list = el({ contains: x => x === input });
  const others = {};
  const env = {
    streams: { targets: [T('main', false)], saved: { prefs: {}, combos: {} }, multiRtmp: false, aitum: false },
    streamsError: null, busyStart: null, stopsRunning: 0, lastSig: {},
    document: { activeElement: input },
    $: sel => sel === '#streamList' ? list : (others[sel] = others[sel] || el()),
    $$: () => [], esc: x => String(x), streamPref: () => ({}), streamLabel: t => t.key, rowStatus: () => '',
    startLocked: () => false, setText: () => {}, updateStreamLines: () => {}, STREAM_TYPES: [],
    updateStreamsInPlace: () => { env.inPlace++; },
    inPlace: 0,
  };
  const names = Object.keys(env).filter(k => k !== 'inPlace');
  const render = new Function(...names, cut('renderStreams') + '\nreturn renderStreams;')(...names.map(n => n === 'updateStreamsInPlace' ? () => { env.inPlace++; } : env[n]));
  let threw = null;
  try { render(true); } catch (e) { threw = e.message; }
  check('a forced redraw while a name is typed leaves the row inputs alone', !threw && list._html === null && env.inPlace === 1, { threw, replaced: list._html !== null, inPlace: env.inPlace });
  try { render(false); } catch (e) { threw = e.message; }
  check('so does an ordinary redraw', !threw && list._html === null && env.inPlace === 2, { threw, inPlace: env.inPlace });
  env.document.activeElement = null;
}

// ---------------------------------------------------------------- custom stream type (finding: no way to enter one)
{
  const list = { _html: null, contains: () => false };
  Object.defineProperty(list, 'innerHTML', { get() { return this._html || ''; }, set(v) { this._html = v; } });
  const any = () => ({ className: '', textContent: '', innerHTML: '' });
  const prefs = { main: { Type: 'Podcast' }, 'aitum:Kick': { Type: 'Kick' } };
  const env = {
    streams: { targets: [T('main', false), T('aitum:Kick', false)], saved: { prefs, combos: {} }, multiRtmp: false, aitum: true },
    streamsError: null, busyStart: null, stopsRunning: 0, lastSig: {}, document: { activeElement: null },
    $: sel => sel === '#streamList' ? list : any(), $$: () => [],
    esc: v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    streamPref: k => prefs[k] || {}, streamLabel: t => t.key, rowStatus: () => '', startLocked: () => false,
    setText: () => {}, updateStreamLines: () => {}, updateStreamsInPlace: () => {}, STREAM_TYPES: ['Twitch', 'YouTube', 'Kick', 'Other'],
  };
  load('renderStreams', env)(true);
  const html = list._html || '';
  check('the type field takes free text', /<input type="text" data-sfield="type"[^>]*list="streamTypeList"[^>]*value="Podcast"/.test(html) && !/<select data-sfield="type"/.test(html), html.slice(0, 300));
  check('the suggestions hold the usual types and every saved one', /<datalist id="streamTypeList">/.test(html) && html.includes('<option value="Twitch">') && html.includes('<option value="Podcast">'), html.slice(0, 300));
}

// ---------------------------------------------------------------- combination copies (finding: names can disappear)
{
  const withC = load('combosWith', {}), without = load('combosWithout', {});
  const saved = JSON.parse('{"Weekend":["main"],"__proto__":["aitum:Kick"]}');   // as the app's JSON comes back
  const a = withC({ Weekend: ['main'] }, '__proto__', ['main']);
  check('saving a combination named __proto__ keeps it', JSON.stringify(a) === '{"Weekend":["main"],"__proto__":["main"]}', JSON.stringify(a));
  const b = without(saved, 'Weekend');
  check('deleting another combination keeps __proto__', JSON.stringify(b) === '{"__proto__":["aitum:Kick"]}', JSON.stringify(b));
  const c = without(saved, '__proto__');
  check('a combination named __proto__ can be deleted', JSON.stringify(c) === '{"Weekend":["main"]}', JSON.stringify(c));
  const d = withC(saved, 'constructor', ['main']);
  check('constructor and replacing an existing name work too', JSON.stringify(withC(d, 'Weekend', ['x'])) === '{"__proto__":["aitum:Kick"],"constructor":["main"],"Weekend":["x"]}', JSON.stringify(withC(d, 'Weekend', ['x'])));
  check('the copies never change the saved object', JSON.stringify(saved) === '{"Weekend":["main"],"__proto__":["aitum:Kick"]}');
}

console.log('\n' + failures.length + ' failure(s)');
process.exit(failures.length ? 1 : 0);
