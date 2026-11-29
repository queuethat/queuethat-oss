import { describe, expect, it } from 'vitest';
import { EMAIL_CHROME, detailRows, renderEmail } from './layout.ts';

describe('renderEmail', () => {
  it('lays text out as escaped paragraphs and links the status page', () => {
    const r = renderEmail({ text: 'Hi <img src=x>\n\nTurn A1 & go', url: 'https://q.test/v/abc' });
    expect(r).toMatchObject({ ok: true, text: 'Hi <img src=x>\n\nTurn A1 & go' });
    expect(r.ok && r.html).toContain('<p>Hi &#60;img src=x&#62;</p><p>Turn A1 &#38; go</p>');
    expect(r.ok && r.html).toContain('<a href="https://q.test/v/abc">');
  });

  it('adds sender and unsubscribe link to marketing mail, once', () => {
    const r = renderEmail({
      text: 'Sale\n\nStop: https://q.test/u?n=1',
      footer: {
        legalName: 'Acme',
        postalAddress: '1 Main St',
        unsubscribeUrl: 'https://q.test/u?n=1',
      },
    });
    expect(r.ok && r.text).toBe('Sale\n\nStop: https://q.test/u?n=1\n\n--\nAcme\n1 Main St');
  });

  it('refuses marketing mail with no postal address or no unsubscribe link', () => {
    expect(
      renderEmail({ text: 'x', footer: { postalAddress: ' ', unsubscribeUrl: 'https://u' } }),
    ).toEqual({
      ok: false,
      code: 'missing_postal_address',
    });
    expect(renderEmail({ text: 'x', footer: { postalAddress: '1 Main St' } })).toEqual({
      ok: false,
      code: 'missing_unsubscribe',
    });
  });

  describe('branded layout', () => {
    const brand = {
      name: 'Demo Barber',
      locationName: 'Portage Ave',
      address: '412 Portage Ave, Winnipeg MB',
      logoUrl: 'https://x.supabase.co/storage/v1/object/public/branding/org/1/branding/logo.png',
      color: '#1f6f5c',
      footerNote: 'Free parking behind the shop.',
      poweredBy: { name: 'QueueThat' },
    };
    const base = {
      text: 'Please come to the front desk.',
      heading: "It's your turn (A002)",
      guestFirstName: 'Sam Smith',
      button: { label: 'Open my ticket', url: 'https://app.test/v/tok' },
      brand,
    };

    it('shows business, greeting, one button and the powered-by line, with a text part', () => {
      const r = renderEmail(base);
      expect(r.ok && r.html).toContain('Demo Barber');
      expect(r.ok && r.html).toContain('Hi Sam,');
      expect(r.ok && r.html).toContain('href="https://app.test/v/tok"');
      expect(r.ok && r.html).toContain('background:#1f6f5c;color:#ffffff');
      expect(r.ok && r.html).toContain('Powered by <b>QueueThat</b>');
      expect(r.ok && r.html).toContain('src="https://x.supabase.co/');
      expect(r.ok && r.text).toContain('Open my ticket: https://app.test/v/tok');
      expect(r.ok && r.text).toContain('412 Portage Ave, Winnipeg MB');
      expect(r.ok && r.html).not.toContain('Source code');
    });

    it('drops the greeting without a name and the powered-by line when hidden', () => {
      const r = renderEmail({
        ...base,
        guestFirstName: null,
        brand: { ...brand, poweredBy: null },
      });
      expect(r.ok && r.html).not.toContain('Hi ');
      expect(r.ok && r.html).not.toContain('QueueThat');
    });

    it('escapes tenant and guest values and refuses unsafe links, images and colours', () => {
      const r = renderEmail({
        ...base,
        guestFirstName: '<script>x</script>',
        button: { label: 'Go', url: 'javascript:alert(1)' },
        brand: {
          ...brand,
          name: '<b>Evil</b>',
          footerNote: '<img src=x>',
          logoUrl: 'http://x/a.png',
          color: 'red;}',
        },
      });
      expect(r.ok && r.html).not.toContain('<script>');
      expect(r.ok && r.html).not.toContain('<img src=x>');
      expect(r.ok && r.html).not.toContain('javascript:');
      expect(r.ok && r.html).not.toContain('http://x/a.png');
      expect(r.ok && r.html).not.toContain('red;}');
      expect(r.ok && r.html).toContain('&#60;b&#62;Evil');
    });

    it('speaks the guest language and picks readable text on a pale colour', () => {
      const r = renderEmail({ ...base, locale: 'es', brand: { ...brand, color: '#ffee88' } });
      expect(r.ok && r.html).toContain('Hola Sam,');
      expect(r.ok && r.html).toContain('Con tecnología de');
      expect(r.ok && r.html).toContain('background:#ffee88;color:#16201c');
    });

    it('still carries the marketing footer', () => {
      const r = renderEmail({
        ...base,
        footer: { postalAddress: '1 Main St', unsubscribeUrl: 'https://u.test/x' },
      });
      expect(r.ok && r.html).toContain('Unsubscribe');
      expect(r.ok && r.text).toContain('Unsubscribe: https://u.test/x');
    });
  });

  it('never turns a non-http URL into a link', () => {
    const r = renderEmail({ text: 'x', url: 'javascript:alert(1)' });
    expect(r.ok && r.html).not.toContain('href="javascript');
  });
});

describe('detailRows', () => {
  const chrome = EMAIL_CHROME.en!;
  it('words the service, people ahead and the database wait for a waiting visit', () => {
    expect(
      detailRows(
        {
          brand_service: 'Haircut',
          brand_ahead: 3,
          brand_eta: { eta_state: 'ok', eta_low: 10, eta_high: 20 },
        },
        chrome,
        'America/Winnipeg',
        'en',
      ),
    ).toEqual([
      ['Service', 'Haircut'],
      ['People ahead', '3'],
      ['Estimated wait', 'About 10–20 min'],
    ]);
  });
  it('leaves out waits that say nothing and keeps zero people ahead', () => {
    expect(
      detailRows({ brand_ahead: 0, brand_eta: { eta_state: 'uncertain' } }, chrome, null, 'en'),
    ).toEqual([['People ahead', '0']]);
    expect(detailRows({ brand_eta: { eta_state: 'next' } }, chrome, null, 'en')).toEqual([
      ['Estimated wait', "You're next"],
    ]);
  });
  it('shows an appointment time in the location zone and its length', () => {
    const rows = detailRows(
      { brand_when: '2026-12-02T20:30:00+00:00', brand_minutes: 30 },
      chrome,
      'UTC',
      'en',
    );
    expect(rows[0]![1]).toContain('8:30');
    expect(rows[1]).toEqual(['Length', '30 min']);
  });
  it('ignores values of the wrong type and renders rows escaped in the email', () => {
    expect(
      detailRows({ brand_service: 5, brand_ahead: 'x', brand_when: 'nope' }, chrome, null, 'en'),
    ).toEqual([]);
    const r = renderEmail({
      text: 'x',
      brand: { name: 'B' },
      details: [['Service', '<b>Cut</b>']],
    });
    expect(r.ok && r.html).toContain('&#60;b&#62;Cut');
    expect(r.ok && r.text).toContain('Service: <b>Cut</b>');
  });
});
