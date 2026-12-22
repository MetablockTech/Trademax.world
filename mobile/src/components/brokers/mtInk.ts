import { useTheme } from '@/hooks/useTheme';

import { MT_PALETTE, type MtInk } from './mtPalette';

export { MT_PALETTE, domainOf, type MtInk } from './mtPalette';

/** The MetaTrader palette for the current theme — see mtPalette. */
export const useMtInk = (): MtInk => {
  const { mode } = useTheme();
  return mode === 'dark' ? MT_PALETTE.dark : MT_PALETTE.light;
};
