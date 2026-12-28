import { describe, expect, it } from 'vitest';
import type { ExtractProgress } from './contract';
import { createFakeGateway } from './fakeGateway';

describe('fake gateway progress contract', () => {
  it('excludes skipped conflicts from total bytes and keeps progress monotonic', async () => {
    const gateway = createFakeGateway({
      archives: {
        'C:\\sample.zip': {
          entries: [
            { path: 'skip.bin', isDir: false, size: 40 },
            { path: 'keep.bin', isDir: false, size: 60 },
          ],
        },
      },
      extract: { 'C:\\sample.zip': { conflicts: ['skip.bin'], delayMs: 0 } },
    });
    const events: ExtractProgress[] = [];
    const result = await gateway.extractArchive(
      {
        jobId: 'job-skip',
        archivePath: 'C:\\sample.zip',
        destination: 'C:\\out',
        entries: null,
      },
      (progress) => events.push(progress),
      () => {
        void gateway.resolveConflict('job-skip', { action: 'skip', applyAll: false });
      },
    );

    expect(result.status).toBe('completed');
    expect(result.extractedCount).toBe(1);
    const skippedIndex = events.findIndex((event) => event.total === 1);
    expect(skippedIndex).toBeGreaterThanOrEqual(0);
    for (const event of events.slice(skippedIndex)) {
      expect(event.totalBytes).toBe(60);
      expect(event.processedBytes).toBeLessThanOrEqual(60);
    }
    const processed = events.map((event) => event.processedBytes);
    expect(processed.every((value, index) => index === 0 || value >= processed[index - 1])).toBe(
      true,
    );
    const last = events[events.length - 1];
    expect(last.processedBytes).toBe(60);
    expect(last.totalBytes).toBe(60);
  });
});
