const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { WhitelistedAddress, KycDocument } = require('../models/Compliance');
const User = require('../models/User');
const affiliateService = require('../services/affiliateService');
const { sendSuccess, asyncHandler, AppError } = require('../utils/errors');
const { KYC_STATUS } = require('../config/constants');

// =============== KYC Document Upload ===============

const UPLOAD_DIR = process.env.KYC_UPLOAD_DIR || path.join(__dirname, '../../uploads/kyc');
// Lazily create the upload dir on first use rather than at module load — a
// read-only volume or permission issue would otherwise crash the entire
// process at startup before MongoDB is even reached.
let _uploadDirReady = false;
const _ensureUploadDir = async (dir = UPLOAD_DIR) => {
  if (_uploadDirReady && dir === UPLOAD_DIR) return;
  try {
    await fsp.mkdir(dir, { recursive: true });
    if (dir === UPLOAD_DIR) _uploadDirReady = true;
  } catch (e) {
    throw new AppError(`KYC upload directory not writable: ${e.message}`, 500);
  }
};

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

/**
 * What each accepted format actually starts with, and the extension it is
 * stored under.
 *
 * The declared `mimeType` is whatever the CLIENT typed into the JSON body —
 * a field, not a fact. Checking it alone accepted any bytes at all as long
 * as the caller said "image/png", and the file was then written to disk
 * under an extension taken from the user-controlled FILENAME, so a document
 * declared as a PNG could land as `.html`.
 */
const FORMATS = {
  'image/jpeg':      { ext: '.jpg',  magic: [[0xFF, 0xD8, 0xFF]] },
  'image/png':       { ext: '.png',  magic: [[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]] },
  'image/webp':      { ext: '.webp', magic: [[0x52, 0x49, 0x46, 0x46]], at8: [0x57, 0x45, 0x42, 0x50] },
  'application/pdf': { ext: '.pdf',  magic: [[0x25, 0x50, 0x44, 0x46, 0x2D]] },
};

/** True when `buf` really is the format `mime` claims. */
const _looksLike = (buf, mime) => {
  const f = FORMATS[mime];
  if (!f) return false;
  const startsWith = (sig, offset = 0) => sig.every((b, i) => buf[offset + i] === b);
  if (!f.magic.some((sig) => startsWith(sig))) return false;
  // WEBP is "RIFF" then four size bytes then "WEBP" — the container alone
  // is also AVI and WAV.
  if (f.at8 && !startsWith(f.at8, 8)) return false;
  return true;
};
const MAX_SIZE = 10 * 1024 * 1024; // 10MB

/**
 * Upload a KYC document. Expects a base64-encoded payload in JSON body
 * to avoid pulling in multer just for this. For large files in production,
 * switch to multer + S3 multipart upload.
 *
 * Body: { docType: 'ID_FRONT' | 'ID_BACK' | 'SELFIE' | 'ADDRESS_PROOF', filename, mimeType, dataBase64 }
 */
const uploadKycDocument = asyncHandler(async (req, res) => {
  const { docType, filename, mimeType, dataBase64 } = req.body;
  if (!docType || !filename || !mimeType || !dataBase64) {
    throw new AppError('docType, filename, mimeType, and dataBase64 are required', 400);
  }
  if (!ALLOWED_MIME.includes(mimeType)) {
    throw new AppError(`Unsupported mime type. Allowed: ${ALLOWED_MIME.join(', ')}`, 400);
  }
  const buf = Buffer.from(dataBase64, 'base64');
  if (buf.length > MAX_SIZE) throw new AppError('File too large (max 10MB)', 400);
  if (buf.length < 100) throw new AppError('File too small / corrupt', 400);

  // The declared type has to match the bytes. Rejecting here rather than
  // at review time is the point: an admin should never be asked to open a
  // "PNG" that is not one.
  if (!_looksLike(buf, mimeType)) {
    throw new AppError(
      `This file is not a valid ${mimeType.split('/')[1].toUpperCase()}. ` +
      'Re-save it and upload again.',
      400,
      'FILE_FORMAT_MISMATCH',
    );
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  // From the VALIDATED mime, never from the filename. The filename belongs
  // to the uploader; the mime has just been checked against the bytes.
  const ext = FORMATS[mimeType].ext;
  const userDir = path.join(UPLOAD_DIR, String(req.userId));
  // Async IO so a slow disk doesn't stall the event loop for the whole
  // process while one user uploads.
  await _ensureUploadDir(UPLOAD_DIR);
  await _ensureUploadDir(userDir);
  const storagePath = path.join(userDir, `${docType}_${Date.now()}${ext}`);
  await fsp.writeFile(storagePath, buf);

  const doc = await KycDocument.create({
    userId: req.userId,
    docType,
    originalFilename: filename,
    storagePath,
    mimeType,
    sizeBytes: buf.length,
    sha256,
    status: 'PENDING',
  });

  // Reflect submission immediately: the first uploaded document moves the user
  // into PENDING (under review). Re-uploads after a REJECTED / NOT_SUBMITTED /
  // PENDING state also stay PENDING. We never downgrade an already-APPROVED user.
  const u = await User.findById(req.userId).select('kycStatus');
  if (u && u.kycStatus !== KYC_STATUS.APPROVED && u.kycStatus !== KYC_STATUS.PENDING) {
    u.kycStatus = KYC_STATUS.PENDING;
    await u.save();
  }

  sendSuccess(res, { id: doc._id, docType, sha256, status: doc.status }, 201);
});

const listKycDocuments = asyncHandler(async (req, res) => {
  const docs = await KycDocument.find({ userId: req.userId })
    .select('-storagePath') // never expose internal paths to user
    .sort({ createdAt: -1 })
    .lean();
  sendSuccess(res, docs);
});

// Admin: stream a KYC file for review
const streamKycFile = asyncHandler(async (req, res) => {
  const doc = await KycDocument.findById(req.params.id);
  if (!doc) throw new AppError('Document not found', 404);

  let stat;
  try {
    stat = await fsp.stat(doc.storagePath);
  } catch (e) {
    throw new AppError('File missing on disk', 404);
  }

  // ── Content-Disposition, RFC 6266 ──
  //
  // A header value may only contain Latin-1. `res.setHeader` THROWS
  // ERR_INVALID_CHAR on anything else, and that throw happens before a
  // byte of the body is written — so an admin opening a document named
  // `आधार-card.pdf` got a 500 and no way to review it at all. On a
  // platform whose users upload आधार by name, that is not an edge case.
  //
  // So: an ASCII-only `filename` that every client understands, plus
  // `filename*` carrying the real name percent-encoded as UTF-8. A client
  // that understands the second prefers it; one that does not still gets a
  // usable name instead of an error page.
  //
  // CR, LF, quotes and backslashes are still stripped first: a header
  // value containing them is how a malicious upload name injects extra
  // response headers.
  const rawName = String(doc.originalFilename || 'document')
    .replace(/[\r\n"\\]/g, '_')
    .slice(0, 200);

  // Latin-1 only, and only printable — the quoted-string fallback.
  const asciiName = rawName.replace(/[^\x20-\x7E]/g, '_') || 'document';
  // RFC 5987 encoding of the real name.
  const utf8Name = encodeURIComponent(rawName).replace(/['()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase());

  res.setHeader('Content-Type', doc.mimeType);
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`,
  );

  const stream = fs.createReadStream(doc.storagePath);
  stream.on('error', (err) => {
    // Headers may already be sent; either way we can't recover gracefully —
    // destroy the connection so the client knows the body is bad rather
    // than hanging on a stalled socket.
    console.error('[compliance] KYC stream error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: 'Stream read failed' });
    } else {
      res.destroy(err);
    }
  });
  stream.pipe(res);
});

// =============== Withdrawal Whitelist ===============

const listWhitelist = asyncHandler(async (req, res) => {
  const items = await WhitelistedAddress.find({ userId: req.userId, isActive: true }).lean();
  sendSuccess(res, items);
});

const addWhitelistEntry = asyncHandler(async (req, res) => {
  const { label, method, currency, address, network, bankDetails } = req.body;
  if (!label || !method || !currency) throw new AppError('label, method, currency required', 400);
  if (method === 'CRYPTO' && !address) throw new AppError('Crypto address required', 400);
  // The broker's USDT switch closes the crypto rail both ways.
  if (method === 'CRYPTO') await require('../middleware/tenantFeature').assertFeature('usdt');
  if (method === 'BANK' && !bankDetails) throw new AppError('Bank details required', 400);

  // Length caps so a pathological payload doesn't bloat the doc.
  if (String(label).length > 64) throw new AppError('label too long (max 64 chars)', 400);
  if (address && String(address).length > 256) {
    throw new AppError('address too long (max 256 chars)', 400);
  }

  // Per-network format validation (mirrors withdrawal-time check) so we
  // never whitelist a TRC20 address against an ERC20 network.
  if (method === 'CRYPTO') {
    const NET_VALIDATORS = {
      ERC20: /^0x[a-fA-F0-9]{40}$/,
      BEP20: /^0x[a-fA-F0-9]{40}$/,
      TRC20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
      BTC:   /^(1|3|bc1)[a-zA-HJ-NP-Z0-9]{25,87}$/,
    };
    const net = String(network || '').toUpperCase();
    const re = NET_VALIDATORS[net];
    if (!re) throw new AppError(`Unsupported network: ${net || '(empty)'}`, 400);
    if (!re.test(String(address).trim())) {
      throw new AppError(`Invalid ${net} address format`, 400);
    }
  }

  // Dedupe: don't create a second active row for the same (userId, method,
  // currency, address) — saves admin confusion and silent duplicate payouts.
  const dedupeFilter = {
    userId: req.userId,
    method,
    currency,
    isActive: true,
  };
  if (method === 'CRYPTO') dedupeFilter.address = address;
  const existing = await WhitelistedAddress.findOne(dedupeFilter);
  if (existing) {
    throw new AppError('This destination is already whitelisted', 409, 'DUPLICATE_WHITELIST');
  }

  // Per doc §12.3: new addresses require email confirmation + 24h cooldown.
  // For MVP we auto-confirm but enforce the 24h cooldown.
  const now = new Date();
  const entry = await WhitelistedAddress.create({
    userId: req.userId,
    label,
    method,
    currency,
    address: address || '',
    network,
    bankDetails,
    confirmedAt: now,
    activeFrom: new Date(now.getTime() + 24 * 60 * 60 * 1000), // 24h cooldown
  });
  sendSuccess(res, entry, 201);
});

const removeWhitelistEntry = asyncHandler(async (req, res) => {
  const entry = await WhitelistedAddress.findOne({ _id: req.params.id, userId: req.userId });
  if (!entry) throw new AppError('Whitelist entry not found', 404);
  entry.isActive = false;
  await entry.save();
  sendSuccess(res, { ok: true });
});

// =============== Affiliate Dashboard ===============

const affiliateSummary = asyncHandler(async (req, res) => {
  const summary = await affiliateService.getReferrerSummary(req.userId);
  const user = await User.findById(req.userId).select('referralCode').lean();
  sendSuccess(res, { ...summary, referralCode: user.referralCode });
});

const affiliateCommissions = asyncHandler(async (req, res) => {
  const { Commission } = require('../models/Compliance');
  const commissions = await Commission.find({ referrerId: req.userId }).sort({ createdAt: -1 }).limit(200).lean();
  sendSuccess(res, commissions);
});

module.exports = {
  uploadKycDocument,
  listKycDocuments,
  streamKycFile,
  listWhitelist,
  addWhitelistEntry,
  removeWhitelistEntry,
  affiliateSummary,
  affiliateCommissions,
};
