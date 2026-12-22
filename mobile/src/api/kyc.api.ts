import { ENDPOINTS } from '@/constants/env';
import type { KycDocType } from '@/utils/profile';

import { get, post } from './client';

/**
 * KYC documents (`/api/compliance/kyc/documents`) — Profile → KYC.
 *
 * An upload is a JSON body carrying the file as BASE64 (no `data:` prefix),
 * and a 10 MB document is ~13 MB of it — minutes on a phone's upstream, so
 * the upload gets its own long timeout instead of the app's default.
 */

export interface KycDocument {
  id: string;
  docType: string;
  originalFilename: string;
  status: string;
  rejectionReason: string | null;
  createdAt: string | null;
}

export interface KycUpload {
  docType: KycDocType;
  filename: string;
  mimeType: string;
  /** The bytes as base64 — NOT a data URL. */
  dataBase64: string;
}

const UPLOAD_TIMEOUT_MS = 180_000;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const adaptKycDocument = (raw: Record<string, unknown>): KycDocument => ({
  id: str(raw._id) || str(raw.id),
  docType: str(raw.docType),
  originalFilename: str(raw.originalFilename) || str(raw.filename),
  status: str(raw.status).toUpperCase() || 'PENDING',
  rejectionReason: str(raw.rejectionReason) || str(raw.reviewNote) || null,
  createdAt: str(raw.createdAt) || null,
});

/** Strip a `data:…;base64,` prefix if one is handed in. */
export const stripDataUrlPrefix = (s: string): string => s.replace(/^data:[^;,]+;base64,/, '');

export const kycApi = {
  /** Newest first; the server's storage path is never included. */
  async documents(): Promise<KycDocument[]> {
    const body = await get<unknown>(ENDPOINTS.kycDocuments, {}, 'kyc.documents');
    const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
    return rows.map(adaptKycDocument);
  },

  /**
   * One document. Moves a NOT_SUBMITTED / REJECTED account to PENDING — the
   * caller re-reads the user afterwards, as the web does.
   */
  async upload(upload: KycUpload): Promise<void> {
    await post<unknown>(
      ENDPOINTS.kycDocuments,
      { ...upload, dataBase64: stripDataUrlPrefix(upload.dataBase64) },
      { timeout: UPLOAD_TIMEOUT_MS },
      'kyc.upload',
    );
  },
};
