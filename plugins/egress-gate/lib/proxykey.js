/**
 * The proxy's own key, so it can look inside HTTPS. Made in memory for each browser launch, never written to disk, and
 * trusted by that one browser only (by fingerprint). It is not installed anywhere, so nothing else on the machine
 * trusts it. Built by hand because Node can sign but cannot make a certificate, and openssl may not be there.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts); const n = body.length;
  const size = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const seq = (...parts) => der(0x30, ...parts);
const ECDSA_SHA256 = seq(der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
const nameOf = (text) => seq(der(0x31, seq(der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from(text)))));
const time = (ms) => der(0x17, Buffer.from(`${new Date(ms).toISOString().replace(/\D/g, '').slice(2, 14)}Z`));

/** host: tests only, to play a real site with a proper certificate. */
export function makeProxyKey({ now = Date.now(), days = 30, host = null } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const serial = randomBytes(12); serial[0] = 0x40 | (serial[0] & 0x3f);
  const NAME = nameOf(host ? `${host} ${serial.toString('hex')}` : 'BotLeash local proxy');
  const tbs = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ECDSA_SHA256, NAME, seq(time(now - 864e5), time(now + days * 864e5)), NAME, spki, ...(host ? [der(0xa3, seq(seq(der(0x06, Buffer.from('551d11', 'hex')), der(0x04, seq(der(0x82, Buffer.from(host)))))))] : []));
  const cert = seq(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`,
    fingerprint: createHash('sha256').update(spki).digest('base64'),
  };
}
