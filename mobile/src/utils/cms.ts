import type { FooterLink } from '@/types/cms';

/** Footer links grouped under their column, columns in the order they first appear (the admin's order). */
export const groupFooterLinks = (links: readonly FooterLink[]): { column: string; links: FooterLink[] }[] => {
  const map = new Map<string, FooterLink[]>();
  for (const l of links) {
    const list = map.get(l.column);
    if (list) list.push(l);
    else map.set(l.column, [l]);
  }
  return [...map.entries()].map(([column, list]) => ({ column, links: list }));
};
