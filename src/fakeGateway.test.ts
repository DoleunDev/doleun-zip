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

  it('records split size, rejects invalid sizes, and checks existing split pieces for conflicts', async () => {
    const first = createFakeGateway({
      folders: ['C:\\folder'],
      create: { fileCount: 1, totalBytes: 10, delayMs: 0 },
    });
    const result = await first.createZip({
      jobId: 'job-split',
      outputPath: 'C:\\out.zip',
      sources: ['C:\\folder'],
      splitSizeBytes: 1024 * 1024,
    });
    expect(result.status).toBe('completed');
    expect(window.__DOLEUN_FAKE_CREATE_REQUESTS__?.[0]?.splitSizeBytes).toBe(1024 * 1024);

    await expect(
      first.createZip({
        jobId: 'job-invalid',
        outputPath: 'C:\\invalid.zip',
        sources: ['C:\\folder'],
        splitSizeBytes: 100,
      }),
    ).rejects.toMatchObject({
      code: 'extraction_failed',
      message: '분할 크기는 1~4096 사이의 정수(MB)로 입력해 주세요.',
    });

    const conflicting = createFakeGateway({
      folders: ['C:\\folder'],
      existingPaths: ['C:\\comic.z02'],
      create: { fileCount: 1, totalBytes: 10, delayMs: 0 },
    });
    let prompts = 0;
    const renamed = await conflicting.createZip(
      {
        jobId: 'job-rename',
        outputPath: 'C:\\comic.zip',
        sources: ['C:\\folder'],
        splitSizeBytes: 1024 * 1024,
      },
      undefined,
      () => {
        prompts += 1;
        void conflicting.resolveConflict('job-rename', { action: 'rename', applyAll: false });
      },
    );
    expect(prompts).toBe(1);
    expect(renamed.outputPath).toBe('C:\\comic (1).zip');
  });
});
