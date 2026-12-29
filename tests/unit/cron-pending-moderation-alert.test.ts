import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('cron pending moderation alert (Fase 2/3)', () => {
  it('query alert moderasi pending memakai created_at (bukan purchase_occurred_at)', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/services/cron.service.ts'), 'utf8');
    const anchor = 'Ada ${pendingCount} data Purchase CAPI yang tertahan';
    const idx = src.indexOf(anchor);
    expect(idx).toBeGreaterThan(-1);
    const windowBefore = src.slice(Math.max(0, idx - 900), idx);
    expect(windowBefore).toContain('created_at: { lt: twentyFourHoursAgo }');
    const windowNoComments = windowBefore.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(windowNoComments).not.toMatch(/purchase_occurred_at\s*:\s*\{/);
  });
});
