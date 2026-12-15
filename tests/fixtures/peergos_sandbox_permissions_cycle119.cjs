// Exercise the real sandbox permission checks without a server or user data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const [checkout] = process.argv.slice(2);
const suite = require(path.join(checkout, 'src/guuu-suite.js'));
const source = fs.readFileSync(path.join(checkout, 'src/components/sandbox/AppSandbox.vue'), 'utf8');
function method(start, end) {
  const from = source.indexOf(`        ${start}`);
  const next = source.slice(from + 1).match(new RegExp(`^\\s*${end.split(/[:(]/)[0]}(?:\\(|:)`, 'm'));
  const to = next ? from + 1 + next.index : -1;
  assert.ok(from >= 0 && to > from, `Missing Vue method ${start}`);
  const body = source.slice(from, to).trim().replace(/,$/, '');
  return vm.runInNewContext(`({${body}})`, {guuuSuite: suite, console: {log() {}}})[start.split(/[:(]/)[0]];
}
const validate = method('validatePermissions:', 'giveUp:');
const underPath = method('isUnderAppPath(', 'isSelectedFolder(');
const selectedFolder = method('isSelectedFolder(', 'expandFilePath(');
const read = 'READ_CHOSEN_FOLDER';
const edit = 'EDIT_CHOSEN_FILE';
function context(overrides = {}) {
  return {
    sandboxAppName: suite.appName, currentAppName: suite.appName, currentFile: null,
    currentPath: null, currentProps: null, isAppPathAFolder: false, appPath: '',
    isSaveActionEnabled: true, PERMISSION_READ_CHOSEN_FOLDER: read,
    PERMISSION_EDIT_CHOSEN_FILE: edit,
    PERMISSION_EXCHANGE_MESSAGES_WITH_FRIENDS: 'EXCHANGE_MESSAGES_WITH_FRIENDS',
    availableAppsForFile: () => [{name: suite.appName}],
    selectedFolders: ['/alice/photos'], selectedFolderStems: ['/alice/photos/'], ...overrides,
  };
}
const props = (permissions = [read], folderAction = true, template = '') => ({permissions, folderAction, template});

test('GUUU tile without a path requires the chosen-folder permission and disables direct save', () => {
  for (const empty of [null, undefined]) {
    const ctx = context({currentFile: empty, currentPath: empty, currentProps: empty});
    assert.equal(validate.call(ctx, props()), true);
    assert.equal(ctx.isAppPathAFolder, false, 'no folder was actually selected');
    assert.equal(ctx.isSaveActionEnabled, false);
    assert.ok(ctx.permissionsMap.get(read));
  }
  const denied = context();
  assert.equal(validate.call(denied, props([])), false);
});

test('No-path exception is restricted to the exact GUUU tile identity and context', () => {
  for (const overrides of [
    {sandboxAppName: 'other_app', currentAppName: 'other_app'},
    {sandboxAppName: 'other_app'}, {currentAppName: 'other_app'},
    {sandboxAppName: 'peergos_guuu_extra', currentAppName: 'peergos_guuu_extra'},
    {currentFile: {isDirectory: false}}, {currentPath: '/alice/file.pdf'}, {currentProps: {}},
  ]) assert.equal(validate.call(context(overrides), props()), false, JSON.stringify(overrides));
});

test('GUUU associated file requires edit permission and does not become a folder grant', () => {
  const file = context({currentFile: {isDirectory: false}, currentPath: '/alice', appPath: '/alice/file.pdf'});
  assert.equal(validate.call(file, props([edit])), true);
  assert.equal(file.isAppPathAFolder, false);
  assert.equal(underPath.call(file, '/alice/file.pdf'), true);
  assert.equal(underPath.call(file, '/alice/file.pdf/child'), false);
  assert.equal(underPath.call(file, '/alice/other.pdf'), false);
  assert.equal(validate.call(file, props([read])), false);
  assert.equal(validate.call(file, props([])), false);
  assert.equal(validate.call(context({currentFile: {}, currentPath: null}), props([edit])), false);
  assert.equal(validate.call(context({currentFile: {}, currentPath: '', currentProps: {}}), props([edit])), false);
  assert.equal(validate.call(context({currentFile: {}, currentPath: '/alice', appPath: ''}), props([edit])), false);
  assert.equal(validate.call(context({currentFile: {}, currentPath: '/alice', appPath: '/alice/file.pdf',
    availableAppsForFile: () => [{name: 'other_app'}]}), props([edit])), false);
  const other = context({sandboxAppName: 'other_app', currentAppName: 'other_app',
    currentFile: {}, currentPath: '/alice', appPath: '/alice/file.pdf'});
  assert.equal(validate.call(other, props([edit])), false);
});

test('Actual file and folder permissions retain upstream validation', () => {
  const file = context({sandboxAppName: 'other_app', currentAppName: 'other_app', currentFile: {},
    currentPath: '/alice', appPath: '/alice/file.pdf'});
  assert.equal(validate.call(file, props([], false)), true);
  assert.equal(file.isSaveActionEnabled, true);
  assert.equal(validate.call(file, props()), false);
  const folder = context({sandboxAppName: 'other_app', currentAppName: 'other_app', currentFile: {},
    currentPath: '/alice', appPath: '/alice/photos', isAppPathAFolder: true});
  assert.equal(validate.call(folder, props()), true);
  assert.equal(folder.isSaveActionEnabled, false);
  assert.equal(validate.call(folder, props([])), false);
  assert.equal(validate.call(folder, props([read], false)), false);
  assert.equal(validate.call(context(), props([read], true, 'messaging')), false);
});

test('A GUUU tile has no implicit path access and selected folder boundaries remain intact', () => {
  const ctx = context();
  assert.equal(validate.call(ctx, props()), true);
  assert.equal(underPath.call(ctx, '/alice/private'), false);
  assert.equal(underPath.call(ctx, '/alice/photos/image.jpg'), false);
  assert.equal(selectedFolder.call(ctx, '/alice/photos'), true);
  assert.equal(selectedFolder.call(ctx, '/alice/photos/image.jpg'), true);
  assert.equal(selectedFolder.call(ctx, '/alice/photos-private/image.jpg'), false);
  assert.equal(selectedFolder.call(ctx, '/alice/private'), false);
  const denied = context();
  assert.equal(validate.call(denied, props([])), false);
  assert.equal(selectedFolder.call(denied, '/alice/photos'), false);
  const folder = context({appPath: '/alice/photos', isAppPathAFolder: true});
  assert.equal(underPath.call(folder, '/alice/photos/image.jpg'), true);
  assert.equal(underPath.call(folder, '/alice/photos-private/image.jpg'), false);
});
