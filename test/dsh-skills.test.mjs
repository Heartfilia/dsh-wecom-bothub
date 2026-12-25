import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-hub-dshskills-'));
const { enabledDshSkills, isDshSkillBlocked, saveEnabledDshSkills } = await import('../server/dsh-skills.mjs');

test('未配置时不限制任何技能', () => {
  assert.equal(enabledDshSkills(), null);
  assert.equal(isDshSkillBlocked('banyan-api'), false);
});

test('配置白名单后只允许名单内的技能', () => {
  saveEnabledDshSkills(['banyan-api', 'office']);
  assert.equal(isDshSkillBlocked('banyan-api'), false);
  assert.equal(isDshSkillBlocked('computer-use'), true);
  assert.deepEqual(enabledDshSkills(), ['banyan-api', 'office']);
});

test('空数组表示全部禁止', () => {
  saveEnabledDshSkills([]);
  assert.equal(isDshSkillBlocked('banyan-api'), true);
});

test('传 null 恢复为不限制，并会去重', () => {
  saveEnabledDshSkills(['a', 'a', 'b']);
  assert.deepEqual(enabledDshSkills(), ['a', 'b']);
  saveEnabledDshSkills(null);
  assert.equal(enabledDshSkills(), null);
  assert.equal(isDshSkillBlocked('whatever'), false);
});
