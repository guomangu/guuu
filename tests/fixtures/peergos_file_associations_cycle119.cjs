// Exercise the real Peergos file/folder association resolver with synthetic files.
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const [checkout] = process.argv.slice(2);
const suite = require(path.join(checkout, 'src/guuu-suite.js'));
const patched = require(path.join(checkout, 'src/mixins/router/index.js')).methods.availableAppsForFile;
const original = require(path.join(checkout, '.original-router.cjs')).methods.availableAppsForFile;
const guuu = {name: suite.appName, displayName: 'GUUU', folderAction: true};
const otherFolder = {name: 'other_folder', displayName: 'Other folder', folderAction: true};
const editor = {name: 'editor', displayName: 'Editor', folderAction: false};
const similar = {name: suite.appName + '_extra', displayName: 'Similar', folderAction: true};
function context(extension = [], mime = [], type = []) {
  return {sandboxedApps: {
    appsInstalled: [guuu, otherFolder, editor, similar],
    appFileExtensionRegistrationMap: new Map([['pdf', extension]]),
    appFileExtensionWildcardRegistrationList: [],
    appMimeTypeRegistrationMap: new Map([['application/pdf', mime]]),
    appMimeTypeWildcardRegistrationList: [],
    appFileTypeRegistrationMap: new Map([['document', type]]),
    appFileTypeWildcardRegistrationList: [],
  }};
}
function file({directory = false, hidden = false} = {}) {
  return {isDirectory: () => directory, getFileProperties: () => ({isHidden: hidden,
    name: 'document.pdf', mimeType: 'application/pdf', getType: () => 'document'})};
}
const names = apps => apps.map(app => app.name);

test('GUUU is offered for associated files through extension, MIME and type matches', () => {
  for (const ctx of [context([guuu, otherFolder, editor, similar]), context([], [guuu]), context([], [], [guuu])]) {
    const result = patched.call(ctx, file());
    assert.ok(names(result).includes(suite.appName));
    assert.ok(!names(result).includes(otherFolder.name));
    assert.ok(!names(result).includes(similar.name));
  }
  assert.deepEqual(names(patched.call(context([guuu, guuu], [guuu]), file())), [suite.appName]);
});

test('GUUU is never offered for an unmatched file and hidden files remain excluded', () => {
  assert.deepEqual(names(patched.call(context(), file())), []);
  assert.deepEqual(names(patched.call(context([guuu]), file({hidden: true}))), []);
});

test('Other apps and folder actions keep upstream behavior', () => {
  const ctx = context([otherFolder, editor, similar], [editor]);
  assert.deepEqual(names(patched.call(ctx, file())), names(original.call(ctx, file())));
  assert.deepEqual(names(patched.call(ctx, file())), [editor.name]);
  assert.deepEqual(names(patched.call(ctx, file({directory: true}))),
    names(original.call(ctx, file({directory: true}))));
  assert.ok(names(patched.call(ctx, file({directory: true}))).includes(suite.appName));
});
