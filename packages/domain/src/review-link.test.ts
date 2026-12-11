import { describe, expect, it } from 'vitest';
import { googleReviewLink } from './review-link.ts';

describe('googleReviewLink', () => {
  it('builds the write-review link from a Place ID', () => {
    expect(googleReviewLink(' ChIJN1t_tDeuEmsRUsoyG83frY4 ')).toBe(
      'https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4',
    );
  });
  it('refuses anything that is not a Place ID', () => {
    expect(googleReviewLink('')).toBeNull();
    expect(googleReviewLink('https://evil.test/x')).toBeNull();
    expect(googleReviewLink('abc')).toBeNull();
  });
});
