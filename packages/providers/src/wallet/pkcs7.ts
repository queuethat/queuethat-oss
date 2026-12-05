// Detached CMS (PKCS#7) SignedData with SHA-256 and RSA PKCS#1 v1.5, which is what Wallet checks
// on a pass's `signature` file. Built by hand over WebCrypto so Deno and Node share it and no
// dependency enters the licence gate.
import {
  issuerAndSerial,
  integer,
  nul,
  octets,
  oid,
  pemBlock,
  seq,
  setOf,
  tlv,
  utcTime,
} from './der.ts';

const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  sha256: '2.16.840.1.101.3.4.2.1',
  rsaEncryption: '1.2.840.113549.1.1.1',
  sha256WithRsa: '1.2.840.113549.1.1.11',
};

/** PEM material for signing. `certificate` is the Pass Type ID cert; `intermediates` the Apple WWDR cert. */
export interface PassSigner {
  certificate: string;
  privateKey: string;
  intermediates: string[];
}

/** Wraps a PKCS#1 RSA key as PKCS#8, which is what WebCrypto imports. */
function toPkcs8(pem: string): Uint8Array {
  if (pem.includes('BEGIN PRIVATE KEY')) return pemBlock(pem, 'PRIVATE KEY');
  const pkcs1 = pemBlock(pem, 'RSA PRIVATE KEY');
  return seq(integer(0), seq(oid(OID.rsaEncryption), nul()), octets(pkcs1));
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** The imported key, cached per PEM: importing on every pass would cost more than the signature. */
function signingKey(pem: string): Promise<CryptoKey> {
  let key = keyCache.get(pem);
  if (!key) {
    key = importKey(pem);
    keyCache.set(pem, key);
  }
  return key;
}

async function importKey(pem: string): Promise<CryptoKey> {
  const der = toPkcs8(pem);
  return await crypto.subtle.importKey(
    'pkcs8',
    der.buffer.slice(der.byteOffset, der.byteOffset + der.length) as ArrayBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

const sha256Id = () => seq(oid(OID.sha256), nul());

/** The DER of a detached signature over `content`, ready to ship as a pass's `signature` file. */
export async function signDetached(
  content: Uint8Array,
  signer: PassSigner,
  now = new Date(),
): Promise<Uint8Array> {
  const cert = pemBlock(signer.certificate, 'CERTIFICATE');
  const chain = signer.intermediates.map((pem) => pemBlock(pem, 'CERTIFICATE'));
  const { issuer, serial } = issuerAndSerial(cert);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', content as BufferSource));

  const attrs = [
    seq(oid(OID.contentType), setOf(oid(OID.data))),
    seq(oid(OID.signingTime), setOf(utcTime(now))),
    seq(oid(OID.messageDigest), setOf(octets(digest))),
  ];
  const signedAttrs = setOf(...attrs); // 0x31 SET: this is what is signed
  attrs.sort(cmp); // setOf sorted a copy; the embedded [0] form must use the same order
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      await signingKey(signer.privateKey),
      signedAttrs as BufferSource,
    ),
  );
  const signerInfo = seq(
    integer(1),
    seq(issuer, serial),
    sha256Id(),
    tlv(0xa0, ...attrs), // [0] IMPLICIT: same bytes, tag 0xA0
    seq(oid(OID.rsaEncryption), nul()),
    octets(signature),
  );
  const signedData = seq(
    integer(1),
    setOf(sha256Id()),
    seq(oid(OID.data)), // detached: no content
    tlv(0xa0, cert, ...chain),
    setOf(signerInfo),
  );
  return seq(oid(OID.signedData), tlv(0xa0, signedData));
}

function cmp(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
