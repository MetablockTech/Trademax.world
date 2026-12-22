import type { FundsView } from '@/navigation/types';

/**
 * How a Funds view moves the hub — the web's `setView`, plus the two pages
 * outside the wallet a view links to.
 */
export interface FundsNav {
  go: (view: FundsView) => void;
  openHelpdesk: () => void;
  openPlans: () => void;
  openProfile: () => void;
}
