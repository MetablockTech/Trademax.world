/**
 * C4 — four separate KYC defects.
 *
 * Run:  node tests/kycDocuments.test.js
 *
 * No network, no database.
 *
 *   1. An admin could not open a document whose FILENAME was not Latin-1.
 *      `res.setHeader` throws ERR_INVALID_CHAR, before a byte of the body is
 *      written, so `आधार-card.pdf` was a 500 with no way to review it. On a
 *      platform whose users upload आधार by name, that is not an edge case.
 *
 *   2. The upload checked the DECLARED mime — a field in the JSON body, not a
 *      fact about the bytes — and then wrote the file under an extension taken
 *      from the user-controlled filename.
 *
 *   3. A document an admin had REJECTED displayed as "Approved" as soon as the
 *      ACCOUNT was approved, so the user never replaced it. The app's per-row
 *      rule (mobile/src/utils/profile.ts kycRowStatus) is loaded and run.
 *
 *   4. The upload form stayed on screen after verification, inviting files
 *      nobody was waiting for. The app's KYC view must hide it, and an admin
 *      must be able to REOPEN verification to bring it back.
 *
 * Test 1 stands up a real HTTP server and asserts the header is actually
 * settable, because the bug was in Node's header validation and no amount of
 * reading the string proves anything about that.
 */

process.env.NODE_ENV = 'test';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { importMobile, readMobile } = require('./helpers/mobileSource');

const root = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const COMPLIANCE_SRC = read('backend/src/controllers/complianceController.js');
const ADMIN_SRC = read('backend/src/controllers/adminController.js');
const KYC_VIEW_SRC = readMobile('components/profile/KycView.tsx');
const PROOF_IMAGE_SRC = readMobile('services/proofImage.ts');

/* ── Harness ─────────────────────────────────────────────────────────── */

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
  }
}

/* ── 1 · the Content-Disposition header ──────────────────────────────── */

/** The shipped header-building lines, compiled and run. */
function buildDisposition(originalFilename) {
  const from = COMPLIANCE_SRC.indexOf('  const rawName = ');
  assert.ok(from >= 0, 'the filename block was not found');
  const to = COMPLIANCE_SRC.indexOf('  );', COMPLIANCE_SRC.indexOf("'Content-Disposition',", from));
  const block = COMPLIANCE_SRC.slice(from, to + 4);

  const captured = {};
  const res = { setHeader: (k, v) => { captured[k] = v; } };
  const doc = { originalFilename, mimeType: 'application/pdf' };
  const stat = { size: 1 };

  new Function('res', 'doc', 'stat', block)(res, doc, stat);
  return captured['Content-Disposition'];
}

/** Can Node actually send it? The only question that matters. */
const settable = (value) => new Promise((resolve) => {
  const srv = http.createServer((req, res) => {
    let ok = true;
    let code = null;
    try { res.setHeader('Content-Disposition', value); }
    catch (e) { ok = false; code = e.code; }
    res.end('x');
    srv.close();
    resolve({ ok, code });
  });
  srv.listen(0, () => {
    http.get({ port: srv.address().port }, () => {}).on('error', () => {});
  });
});

(async () => {
  const NAMES = [
    'passport.pdf',
    'आधार-card.pdf',
    'документ.jpg',
    '身份证.png',
    'paspoort-café.png',
    'emoji-📄.pdf',
  ];

  await test('every filename produces a header Node will actually send', async () => {
    for (const name of NAMES) {
      const header = buildDisposition(name);
      const { ok, code } = await settable(header);
      assert.ok(ok, `${name} still throws ${code}`);
    }
  });

  await test('the real name survives, percent-encoded as UTF-8', async () => {
    const header = buildDisposition('आधार-card.pdf');
    assert.ok(header.includes("filename*=UTF-8''"), 'no RFC 5987 parameter');
    assert.strictEqual(
      decodeURIComponent(header.split("filename*=UTF-8''")[1]),
      'आधार-card.pdf',
      'the decoded name is not the original',
    );
  });

  await test('an ASCII fallback is offered for clients that ignore filename*', async () => {
    const header = buildDisposition('आधार-card.pdf');
    const quoted = /filename="([^"]*)"/.exec(header);
    assert.ok(quoted, 'no quoted filename');
    // Latin-1 printable only — that is the whole constraint.
    assert.ok(/^[\x20-\x7E]*$/.test(quoted[1]), `fallback is not ASCII: ${quoted[1]}`);
    assert.ok(quoted[1].length > 0, 'the fallback is empty');
  });

  await test('header injection is still refused', async () => {
    // The protection that was already there must survive the rewrite.
    const header = buildDisposition('a"\r\nX-Injected: 1\r\n\r\nb.pdf');
    assert.ok(!/[\r\n]/.test(header), 'CR/LF reached the header value');
    const { ok } = await settable(header);
    assert.ok(ok, 'the sanitised value is not settable');
  });

  await test('a document with no filename still gets one', async () => {
    for (const empty of ['', null, undefined]) {
      const header = buildDisposition(empty);
      assert.ok(/filename="[^"]+"/.test(header), `empty name produced ${header}`);
      const { ok } = await settable(header);
      assert.ok(ok);
    }
  });

  /* ── 2 · the bytes must match the declared format ─────────────────── */

  /** The shipped magic-byte check. */
  function looksLike() {
    const from = COMPLIANCE_SRC.indexOf('const FORMATS = {');
    const to = COMPLIANCE_SRC.indexOf('};', COMPLIANCE_SRC.indexOf('const _looksLike'));
    const block = COMPLIANCE_SRC.slice(from, to + 2);
    return new Function(`${block}\nreturn { FORMATS, _looksLike };`)();
  }

  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0]);
  const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0]);
  const pdf = Buffer.from('%PDF-1.7\n...');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
  const html = Buffer.from('<html><script>alert(1)</script>');

  await test('accepts each format when the bytes agree', () => {
    const { _looksLike } = looksLike();
    assert.ok(_looksLike(png, 'image/png'));
    assert.ok(_looksLike(jpeg, 'image/jpeg'));
    assert.ok(_looksLike(pdf, 'application/pdf'));
    assert.ok(_looksLike(webp, 'image/webp'));
  });

  await test('refuses bytes that are not what the upload claims', () => {
    const { _looksLike } = looksLike();
    // The upload said image/png and sent HTML. The declared mime was the ONLY
    // thing checked before, so this was stored and streamed back as a PNG.
    assert.ok(!_looksLike(html, 'image/png'));
    assert.ok(!_looksLike(png, 'application/pdf'));
    assert.ok(!_looksLike(pdf, 'image/jpeg'));
  });

  await test('a RIFF container that is not WEBP is refused', () => {
    // "RIFF" alone is also AVI and WAV — the marker at offset 8 is the format.
    const { _looksLike } = looksLike();
    const avi = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI ')]);
    assert.ok(!_looksLike(avi, 'image/webp'));
  });

  await test('the stored extension comes from the mime, not the filename', () => {
    // `path.extname(filename)` meant a document declared image/png could be
    // written to disk as `.html`.
    assert.ok(
      COMPLIANCE_SRC.includes('const ext = FORMATS[mimeType].ext;'),
      'the extension is still taken from the filename',
    );
    assert.ok(
      !COMPLIANCE_SRC.includes('const ext = path.extname(filename)'),
      'the old filename-derived extension is still there',
    );
    const { FORMATS } = looksLike();
    assert.strictEqual(FORMATS['image/png'].ext, '.png');
    assert.strictEqual(FORMATS['application/pdf'].ext, '.pdf');
  });

  /* ── 3 · a rejected document never reads "Approved" ───────────────── */

  /** The app's per-row status rule, as shipped. */
  const { kycRowStatus: rowStatus } = await importMobile('utils/profile.ts');

  await test('a REJECTED document stays rejected on an APPROVED account', () => {
    // An account can be approved on the strength of the other documents while
    // one is still wrong. That one said "Approved", so it was never replaced.
    assert.strictEqual(rowStatus('REJECTED', 'APPROVED'), 'REJECTED');
  });

  await test('an APPROVED document stays approved on a REJECTED account', () => {
    assert.strictEqual(rowStatus('APPROVED', 'REJECTED'), 'APPROVED');
  });

  await test('a PENDING row still inherits a decided account status', () => {
    // The lag this fallback was written for: older reviews set the account
    // status and left the documents alone.
    assert.strictEqual(rowStatus('PENDING', 'APPROVED'), 'APPROVED');
    assert.strictEqual(rowStatus('PENDING', 'REJECTED'), 'REJECTED');
  });

  await test('a PENDING row is left pending while the account is undecided', () => {
    assert.strictEqual(rowStatus('PENDING', 'PENDING'), 'PENDING');
    assert.strictEqual(rowStatus('PENDING', 'NOT_SUBMITTED'), 'PENDING');
  });

  await test('the KYC view labels each row with that rule', () => {
    assert.ok(KYC_VIEW_SRC.includes('kycRowStatus(d.status, rawStatus)'), 'the rows no longer use kycRowStatus');
  });

  /* ── 4 · no upload form once verified, and a way to reopen ────────── */

  await test('the upload card is hidden on a verified account', () => {
    assert.ok(
      KYC_VIEW_SRC.includes("{status === 'APPROVED' ? ("),
      'the upload form still renders unconditionally',
    );
    assert.ok(KYC_VIEW_SRC.includes('Verification complete'), 'nothing replaces it');
  });

  await test('an admin can REOPEN without revoking anything', () => {
    // Rejecting would be the only lever otherwise, and REJECTED revokes
    // deposits and withdrawals over a document that is merely missing.
    assert.ok(ADMIN_SRC.includes("decision === 'REOPEN'"), 'no reopen decision');
    // Line-ending agnostic — this checkout is CRLF.
    const reopenAt = ADMIN_SRC.indexOf("decision === 'REOPEN'");
    const branch = ADMIN_SRC.slice(reopenAt, reopenAt + 260);
    assert.ok(
      branch.includes('user.kycStatus = KYC_STATUS.PENDING;'),
      'reopen does not set PENDING',
    );
    assert.ok(
      !branch.includes('KYC_STATUS.REJECTED'),
      'reopen still marks the account rejected',
    );
  });

  await test('reopening does not overwrite verdicts already given', () => {
    assert.ok(
      ADMIN_SRC.includes("if (decision !== 'REOPEN') {"),
      'reopen still rewrites the documents',
    );
  });

  await test('the app only ever uploads a format the server accepts', () => {
    // Every photo is re-encoded to JPEG before upload and declared as such, so
    // the declared type is one the magic-byte check above knows.
    assert.ok(PROOF_IMAGE_SRC.includes("mimeType: 'image/jpeg'"), 'the picked image is no longer re-encoded to JPEG');
    assert.ok(KYC_VIEW_SRC.includes('mimeType: picked.image.mimeType,'), 'the upload no longer declares the re-encoded type');
    assert.ok(looksLike().FORMATS['image/jpeg'], 'the server no longer accepts JPEG');
  });

  /* ── Teeth ────────────────────────────────────────────────────────── */

  await test('FAILS against the old sanitiser — proving this test has teeth', async () => {
    const old = String('आधार-card.pdf').replace(/[\r\n"\\]/g, '_').slice(0, 200);
    const { ok, code } = await settable(`inline; filename="${old}"`);
    assert.strictEqual(ok, false, 'the old header was settable after all');
    assert.strictEqual(code, 'ERR_INVALID_CHAR');
  });

  console.log(results.join('\n'));
  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
