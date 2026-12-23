import { afterEach, describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { CommonCrawlService } from './common-crawl-service.js';
import { DomainIndexEntryRaw } from './model/domain-index-entry-raw.js';

describe('CommonCrawlService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('extracts sentence text from HTML with the patched parser dependencies', async () => {
    const service: CommonCrawlService = new CommonCrawlService();
    const entry: DomainIndexEntryRaw = mock<DomainIndexEntryRaw>({ languages: 'eng' });
    const pullPageEntry = vi.spyOn(service, 'pullPageEntry').mockResolvedValue({
      protocol: 'WARC/1.0',
      headers: {},
      content: '<article><p>Alpha &amp; beta.</p><div>Gamma <span>Delta.</span></div><p>No sentence</p></article>',
    });

    expect(await service.readPageData(entry)).toEqual({ eng: ['Alpha & beta.', 'Gamma Delta.', 'Delta.'] });
    expect(pullPageEntry).toHaveBeenCalledExactlyOnceWith(entry);
  });
});
