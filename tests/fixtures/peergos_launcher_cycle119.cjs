// Run the actual patched Vue methods with a small Peergos context, without a server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const [checkout] = process.argv.slice(2);
const suite = require(path.join(checkout, 'src/guuu-suite.js'));
const patched = fs.readFileSync(path.join(checkout, 'src/views/Launcher.vue'), 'utf8');
const original = fs.readFileSync(path.join(checkout, '.original-launcher.vue'), 'utf8');

function method(source, start, end) {
  const from = source.indexOf(`        ${start}`);
  const to = source.indexOf(`\n        ${end}`, from + 1);
  assert.ok(from >= 0 && to > from, `Missing Vue method ${start}`);
  const body = source.slice(from, to).trim().replace(/,$/, '');
  return vm.runInNewContext(`({${body}})`, {guuuSuite: suite})[start.split(/[:(]/)[0]];
}
const launch = method(patched, 'launchAppFromUI:', 'getMirrorBatId(');
const oldLaunch = method(original, 'launchAppFromUI:', 'getMirrorBatId(');
const appOpen = method(patched, 'appOpen(', 'loadInstalledApps(');
const oldAppOpen = method(original, 'appOpen(', 'loadInstalledApps(');

function context() {
  const events = [];
  const resolved = value => ({thenApply(callback) { callback(value); }});
  return {
    events, context: {username: 'alice'},
    launchApp(...args) { events.push(['launch', ...args]); },
    openFileOrDir(...args) { events.push(['open', ...args]); },
    uploadEmptyFileToFolder(...args) { events.push(['upload', ...args]); return resolved(true); },
    findFile(...args) { events.push(['find', ...args]); return resolved({}); },
  };
}
function state(ctx) {
  return JSON.parse(JSON.stringify(ctx)); // Ignore functions and compare values across VM realms.
}
function exercise(fn, app) {
  const ctx = context();
  fn.call(ctx, app);
  const before = state(ctx);
  if (ctx.prompt_consumer_func) ctx.prompt_consumer_func('  sample.txt  ', '/alice/docs');
  if (ctx.selectedFileFromPicker) ctx.selectedFileFromPicker('/alice/docs/sample.txt');
  if (ctx.selectedFoldersFromPicker) ctx.selectedFoldersFromPicker(['/alice/docs']);
  return {before, after: state(ctx)};
}

test('GUUU tile launches directly even with createFile, openFile and folderAction', () => {
  for (const flags of [{}, {createFile: true}, {folderAction: true},
    {createFile: true, openFile: true, folderAction: true}]) {
    const ctx = context();
    launch.call(ctx, {name: suite.appName, ...flags});
    assert.deepEqual(ctx.events, [['launch', suite.appName]]);
    for (const key of ['showNewFilePicker', 'showFilePicker', 'showFolderPicker',
      'prompt_consumer_func', 'selectedFileFromPicker', 'selectedFoldersFromPicker'])
      assert.equal(ctx[key], undefined, `${key} must remain untouched`);
  }
});

test('Other tiles keep upstream create, open-file, folder and launch behavior and priority', () => {
  for (let mask = 0; mask < 8; mask++) {
    const app = {name: 'other_app', createFile: !!(mask & 1), openFile: !!(mask & 2),
      folderAction: !!(mask & 4), primaryFileExtension: 'txt',
      newFileExtensions: ['txt'], openFileFilters: ['txt']};
    assert.deepEqual(exercise(launch, app), exercise(oldLaunch, app), `flags ${mask}`);
  }
  for (const name of ['peergos_guuu_extra', 'Peergos_GUUU', 'another_app']) {
    const app = {name, createFile: true, folderAction: true};
    assert.deepEqual(exercise(launch, app), exercise(oldLaunch, app), name);
  }
});

test('Ordinary create, open-file and folder flows receive the selected paths', () => {
  const create = exercise(launch, {name: 'other_app', createFile: true});
  assert.equal(create.before.showNewFilePicker, true);
  assert.deepEqual(create.after.events, [['upload', 'other_app', '/alice/docs', 'sample.txt'],
    ['find', '//alice/docs/sample.txt'], ['open', 'other_app', '//alice/docs', {filename: 'sample.txt'}]]);
  const file = exercise(launch, {name: 'other_app', openFile: true});
  assert.equal(file.before.showFilePicker, true);
  assert.deepEqual(file.after.events, [['open', 'other_app', '/alice/docs', {filename: 'sample.txt'}]]);
  const folder = exercise(launch, {name: 'other_app', folderAction: true});
  assert.equal(folder.before.showFolderPicker, true);
  assert.deepEqual(folder.after.events, [['open', 'other_app', '/alice', {filename: 'docs'}]]);
});

test('Explicit GUUU file and directory menu actions still open the selected item', () => {
  for (const directory of [false, true]) {
    for (const fn of [oldAppOpen, appOpen]) {
      const ctx = context();
      let stopped = false;
      fn.call(ctx, {stopPropagation() { stopped = true; }}, suite.appName, '/alice/docs',
        {isDirectory: () => directory, getName: () => 'file.pdf'});
      assert.equal(stopped, true);
      assert.equal(ctx.showAppMenu, false);
      assert.equal(ctx.availableApps.length, 0);
      assert.deepEqual(state(ctx.events), [['open', suite.appName, '/alice/docs',
        {filename: directory ? '' : 'file.pdf'}]]);
    }
  }
});

test('Canceled or empty selections do not open files or folders', () => {
  const create = context();
  launch.call(create, {name: 'other_app', createFile: true});
  create.prompt_consumer_func(null, '/alice');
  create.prompt_consumer_func('   ', '/alice');
  const file = context();
  launch.call(file, {name: 'other_app', openFile: true});
  file.selectedFileFromPicker(null);
  const folder = context();
  launch.call(folder, {name: 'other_app', folderAction: true});
  folder.selectedFoldersFromPicker([]);
  for (const ctx of [create, file, folder]) assert.deepEqual(ctx.events, []);
});
