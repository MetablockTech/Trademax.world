import { ENDPOINTS } from '@/constants/env';

import { get } from './client';

/**
 * The Algorooms link. `status` says whether this site has it on; `ssoUrl`
 * mints the signed landing URL the app hands to the browser, where Algorooms
 * opens already signed in with this account (and symbol) selected.
 */
export interface AlgoStatus {
  enabled: boolean;
  url: string | null;
  linkDays: number;
}

export interface AlgoSsoLink {
  url: string;
  expiresIn: number;
  symbol: string | null;
}

interface Envelope<T> {
  success: boolean;
  data: T;
}

export const algoStatus = async (): Promise<AlgoStatus> => {
  const res = await get<Envelope<AlgoStatus>>(ENDPOINTS.algoStatus, {}, 'algo.status');
  return res.data;
};

export const algoSsoUrl = async (accountId: string, symbol?: string): Promise<AlgoSsoLink> => {
  const res = await get<Envelope<AlgoSsoLink>>(
    ENDPOINTS.algoSso,
    { params: { accountId, ...(symbol ? { symbol } : {}) } },
    'algo.sso',
  );
  return res.data;
};
