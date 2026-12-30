// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { claudeSetupFile } from './claude-setup.ts';

it('is off until it is switched on, and keeps what it was switched to', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'claude-setup-'));
  onTestFinished(() => rm(folder, { recursive: true }));
  const file = path.join(folder, 'claude-setup');
  const setting = claudeSetupFile(file);
  expect(await setting.read()).toBe(false);
  await setting.write(true);
  expect(await claudeSetupFile(file).read()).toBe(true);
  await setting.write(false);
  expect(await setting.read()).toBe(false);
});
