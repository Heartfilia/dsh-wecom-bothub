import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  workspaceViolation,
  hardDenial,
  normalizePermission,
  normalizeAuthorizationUsers,
} from '../server/safety.mjs';

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-ws-'));

test('工作区内的相对路径放行', () => {
  assert.equal(workspaceViolation('read', { file_path: 'notes.md' }, workspace), '');
});

test('拒绝跳出工作区的上级目录', () => {
  assert.match(workspaceViolation('read', { file_path: '../secret.txt' }, workspace), /工作区/);
});

test('拒绝工作区外的绝对路径', () => {
  assert.notEqual(workspaceViolation('read', { file_path: '/etc/passwd' }, workspace), '');
});

test('拒绝 shell 命令里的 ../ 与家目录引用', () => {
  assert.notEqual(workspaceViolation('bash', { command: 'cat ../x' }, workspace), '');
  assert.notEqual(workspaceViolation('bash', { command: 'cat ~/.ssh/id_rsa' }, workspace), '');
});

test('未确定工作区时拒绝文件访问', () => {
  assert.notEqual(workspaceViolation('read', { file_path: 'notes.md' }, ''), '');
});

test('硬拒绝危险命令', () => {
  assert.match(hardDenial('bash', { command: 'kill -9 1' }), /禁止/);
  assert.match(hardDenial('bash', { command: 'screencapture -x /tmp/a.png' }), /禁止/);
  assert.match(hardDenial('bash', { command: 'shutdown -h now' }), /禁止/);
});

test('硬拒绝按工具名生效', () => {
  assert.match(hardDenial('computer_use', {}), /禁止/);
});

test('只读命令不触发硬拒绝', () => {
  assert.equal(hardDenial('bash', { command: 'ls -la' }), '');
  assert.equal(hardDenial('read', { file_path: 'a.md' }), '');
});

test('权限档位只接受安全值', () => {
  assert.equal(normalizePermission('workspace-write'), 'workspace-write');
  assert.equal(normalizePermission('danger-full-access'), 'read-only');
  assert.equal(normalizePermission(''), 'read-only');
});

test('授权使用者去重、去空并截断', () => {
  assert.deepEqual(normalizeAuthorizationUsers('a, b a'), ['a', 'b']);
  assert.deepEqual(normalizeAuthorizationUsers(['x', ' x ', '']), ['x']);
});
