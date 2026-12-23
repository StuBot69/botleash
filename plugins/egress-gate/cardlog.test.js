import { describe, expect, test } from '@jest/globals';
import { createAuditLog } from './lib/audit.js';
import { guardedRead, plainUrl } from './lib/facts.js';

describe('a card number in an address is not written down', () => {
  const card = ['4242.4242.4242.4242', '4242_4242_4242_4242', '4242%2E4242%2E4242%2E4242', '%34242424242424242', '4242/4242/4242/4242'];
  test.each(card)('%s', (c) => {
    for (const url of [`https://s.example/x/${c}/y`, `https://s.example/x?${c}=1`, `https://s.example/x?c=${c}`]) {
      const log = createAuditLog(); log.record({ method: 'GET', url, decision: 'refused', reason: 'x' });
      for (const kept of [plainUrl(url), log.list()[0].url]) { expect(kept).toMatch(/^https:\/\/s\.example\//); expect(decodeURIComponent(kept)).not.toMatch(/4242/); }
    }
  });
  test('other addresses are kept as they were', () => { const url = 'https://s.example/order/2026.12.23?id=7'; const log = createAuditLog(); log.record({ method: 'GET', url, decision: 'refused', reason: 'x' }); expect(log.list()[0].url).toBe(url); });
});

describe('ordinary reads stay silent', () => {
  test.each([
    ['https://s.example/buy-button.png?v=3', 'image'], ['https://s.example/checkout.js?ts=1766480000000', 'script'], ['https://s.example/pay.svg?w=24&h=24', 'image'], ['https://s.example/PayPal/logo', 'image'],
    ['https://s.example/checkout', 'main_frame'], ['https://s.example/checkout;jsessionid=A1', 'main_frame'], ['https://s.example/paymentsGuide', 'main_frame'], ['https://s.example/a?filter[size]=5&ids[]=2', 'xmlhttprequest'],
    ['https://s.example/getDisplayName?user=1', 'xmlhttprequest'], ['https://s.example/a?id=6200000000000001', 'image'], ['https://s.example/a?at=20261223095000', 'image'],
  ])('%s (%s)', (url, type) => expect(guardedRead(url, type)).toBe(null));
});
