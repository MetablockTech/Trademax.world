import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import { PROOF_MAX_DATA_URL } from '@/utils/funds';
import { logger } from '@/utils/logger';

/**
 * A payment screenshot, ready to post as proof of a deposit.
 *
 * The server takes the proof as a data: URL inside the JSON body and refuses
 * one longer than ~700 KB ("Screenshot too large. Please compress to under
 * 500KB."). A phone screenshot straight off the camera roll is often several
 * megabytes, so the picked image is re-encoded as JPEG and scaled down, step by
 * step, until it fits — the web asks the user to compress it themselves; a
 * phone can just do it.
 */
export interface ProofImage {
  /** `data:image/jpeg;base64,…` — what the server stores. */
  dataUrl: string;
  mimeType: 'image/jpeg';
  /** A local file for the preview. */
  uri: string;
  width: number;
  height: number;
}

export type ProofPick =
  | { ok: true; image: ProofImage }
  | { ok: false; reason: 'cancelled' }
  | { ok: false; reason: 'too-large' | 'failed'; message: string };

/** Long edge in pixels, JPEG quality — tried in order until one fits. */
const LADDER: readonly { edge: number; compress: number }[] = [
  { edge: 1600, compress: 0.7 },
  { edge: 1280, compress: 0.6 },
  { edge: 1024, compress: 0.5 },
  { edge: 800, compress: 0.45 },
];

/** Headroom under the server's cap for the JSON around it. */
const TARGET = PROOF_MAX_DATA_URL - 32 * 1024;

/**
 * Pick one image and re-encode it down the ladder until its data URL fits
 * `maxDataUrl`. The deposit proof and a support ticket's attachment share
 * this; only the cap and the words differ.
 */
export const pickCompressedImage = async (opts: {
  maxDataUrl: number;
  tooLargeMessage: string;
  failedMessage: string;
}): Promise<ProofPick> => {
  try {
    // The system photo picker needs no permission prompt on Android or iOS 14+.
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: false,
      quality: 1,
    });
    const asset = result.canceled ? null : result.assets?.[0];
    if (!asset) return { ok: false, reason: 'cancelled' };

    const portrait = asset.height >= asset.width;
    const longEdge = Math.max(asset.width, asset.height);

    for (const step of LADDER) {
      const resize = longEdge > step.edge
        ? [{ resize: portrait ? { height: step.edge } : { width: step.edge } }]
        : [];
      const out = await manipulateAsync(asset.uri, resize, {
        compress: step.compress,
        format: SaveFormat.JPEG,
        base64: true,
      });
      if (!out.base64) continue;
      const dataUrl = `data:image/jpeg;base64,${out.base64}`;
      if (dataUrl.length <= opts.maxDataUrl) {
        return {
          ok: true,
          image: { dataUrl, mimeType: 'image/jpeg', uri: out.uri, width: out.width, height: out.height },
        };
      }
    }
    return {
      ok: false,
      reason: 'too-large',
      message: opts.tooLargeMessage,
    };
  } catch (error) {
    logger.warn('[proof] could not read the picked image', { error });
    return { ok: false, reason: 'failed', message: opts.failedMessage };
  }
};

export const pickProofImage = (): Promise<ProofPick> =>
  pickCompressedImage({
    maxDataUrl: TARGET,
    tooLargeMessage: 'That image is too large to attach even after compressing. Crop it to the payment confirmation and try again.',
    failedMessage: 'Could not read that image. Try another screenshot.',
  });
