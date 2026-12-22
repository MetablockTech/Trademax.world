import React, { useCallback, useMemo, useState } from 'react';
import {
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type TextStyle,
} from 'react-native';

import { APP_SCHEME } from '@/constants/brand';
import { ENV } from '@/constants/env';
import { useTheme } from '@/hooks/useTheme';
import type { Theme } from '@/constants/theme';
import {
  attrAspectRatio,
  classifyLink,
  collapseWhitespace,
  hasBlockDescendant,
  isBlock,
  parseHtml,
  resolveMediaUrl,
  textContent,
  type HtmlElement,
  type HtmlNode,
} from '@/utils/htmlParse';

/**
 * Admin-authored HTML, drawn natively — what the web renders raw with
 * `dangerouslySetInnerHTML` (global alerts, CMS pages, news): headings,
 * paragraphs, lists, quotes, links, images, tables.
 *
 * Only known elements render — utils/htmlParse drops scripts, styles, frames
 * and embeds with their content, and inline styles and handlers are never
 * read — so an announcement cannot run code or restyle the app. A link to an
 * app path goes to `onInternalLink` when the screen gives one, else to that
 * page of the web app; http(s), mailto and tel open outside; anything else
 * is not followed.
 *
 * Ported from advance-ai-trader's components/news/HtmlContent, drawn with
 * this app's colours.
 */

export interface HtmlContentProps {
  html: string | null | undefined;
  /** An app path ("/wallet") the screen can open itself. Absent → the web page for it. */
  onInternalLink?: (path: string) => void;
  /** Body text size; the heading scale follows it. */
  size?: number;
  testID?: string;
}

/** The web app's origin — the API's host in this deployment (`/uploads/…` images, page fallbacks). */
const ORIGIN = ENV.webOrigin;
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

interface Ctx {
  theme: Theme;
  size: number;
  onLink: (href: string) => void;
  /** An enclosing <a> — an image inside a link opens it. */
  href: string | null;
  quote: boolean;
  listDepth: number;
}

const inlineStyle = (tag: string, ctx: Ctx): TextStyle | null => {
  const c = ctx.theme.colors;
  switch (tag) {
    case 'strong':
    case 'b':
      return { fontWeight: '700', color: c.text };
    case 'em':
    case 'i':
    case 'cite':
    case 'dfn':
      return { fontStyle: 'italic' };
    case 'u':
    case 'ins':
      return { textDecorationLine: 'underline' };
    case 's':
    case 'strike':
    case 'del':
      return { textDecorationLine: 'line-through' };
    case 'code':
    case 'kbd':
    case 'samp':
    case 'tt':
      return { fontFamily: MONO, backgroundColor: c.surfaceSunken, fontSize: ctx.size * 0.9 };
    case 'mark':
      return { backgroundColor: c.warningSoft, color: c.text };
    case 'small':
    case 'sub':
    case 'sup':
      return { fontSize: ctx.size * 0.8 };
    case 'a':
      return { color: c.accent, textDecorationLine: 'underline' };
    default:
      return null;
  }
};

/** Trim the whitespace at the edges of an inline run, as block layout does. */
const trimRun = (nodes: HtmlNode[]): HtmlNode[] => {
  const out = [...nodes];
  // A trailing <br> ends the block; it does not add an empty line.
  while (out.length && out[out.length - 1]?.type === 'element' && (out[out.length - 1] as HtmlElement).tag === 'br') out.pop();
  const first = out[0];
  if (first && first.type === 'text') out[0] = { type: 'text', text: first.text.replace(/^[\t\n\f\r ]+/, '') };
  const lastIdx = out.length - 1;
  const last = out[lastIdx];
  if (last && last.type === 'text') out[lastIdx] = { type: 'text', text: last.text.replace(/[\t\n\f\r ]+$/, '') };
  return out;
};

const runHasContent = (nodes: readonly HtmlNode[]): boolean =>
  nodes.some((n) => (n.type === 'text' ? n.text.replace(/[\t\n\f\r ]+/g, '') !== '' : n.tag === 'br' || runHasContent(n.children)));

const renderInline = (nodes: readonly HtmlNode[], ctx: Ctx, key: string, pre = false): React.ReactNode[] =>
  nodes.map((n, i) => {
    const k = `${key}.${i}`;
    if (n.type === 'text') return pre ? n.text : collapseWhitespace(n.text);
    if (n.tag === 'br') return '\n';
    if (n.tag === 'a') {
      const href = n.attrs.href ?? '';
      const target = classifyLink(href, { appScheme: APP_SCHEME });
      return (
        <Text
          key={k}
          style={target.kind === 'ignore' ? null : inlineStyle('a', ctx)}
          accessibilityRole={target.kind === 'ignore' ? undefined : 'link'}
          onPress={target.kind === 'ignore' ? undefined : () => ctx.onLink(href)}
        >
          {renderInline(n.children, ctx, k, pre)}
        </Text>
      );
    }
    return (
      <Text key={k} style={inlineStyle(n.tag, ctx)}>
        {renderInline(n.children, ctx, k, pre)}
      </Text>
    );
  });

const baseText = (ctx: Ctx): TextStyle => ({
  fontSize: ctx.size,
  lineHeight: Math.round(ctx.size * 1.6),
  color: ctx.quote ? ctx.theme.colors.textTertiary : ctx.theme.colors.textSecondary,
  fontStyle: ctx.quote ? 'italic' : 'normal',
});

const Paragraph = ({ nodes, ctx, style }: { nodes: HtmlNode[]; ctx: Ctx; style?: TextStyle }): React.JSX.Element => (
  <Text style={[baseText(ctx), style]}>{renderInline(trimRun(nodes), ctx, 'p')}</Text>
);

/**
 * Flow content: consecutive inline nodes become one paragraph of nested Text;
 * block elements become Views. An inline element holding a block (an image
 * in a link) is laid out as a container.
 */
const renderFlow = (nodes: readonly HtmlNode[], ctx: Ctx, key: string): React.ReactNode[] => {
  const out: React.ReactNode[] = [];
  let run: HtmlNode[] = [];
  const flush = (): void => {
    if (runHasContent(run)) out.push(<Paragraph key={`${key}.r${out.length}`} nodes={run} ctx={ctx} />);
    run = [];
  };
  nodes.forEach((n, i) => {
    if (n.type === 'element' && isBlock(n)) {
      flush();
      out.push(renderBlock(n, ctx, `${key}.${i}`));
    } else if (n.type === 'element' && hasBlockDescendant(n)) {
      flush();
      const inner = n.tag === 'a' ? { ...ctx, href: n.attrs.href ?? null } : ctx;
      out.push(...renderFlow(n.children, inner, `${key}.${i}`));
    } else {
      run.push(n);
    }
  });
  flush();
  return out;
};

const HEADING_SCALE: Record<string, { scale: number; weight: TextStyle['fontWeight'] }> = {
  h1: { scale: 1.75, weight: '700' },
  h2: { scale: 1.45, weight: '700' },
  h3: { scale: 1.2, weight: '600' },
  h4: { scale: 1.05, weight: '700' },
  h5: { scale: 0.95, weight: '700' },
  h6: { scale: 0.9, weight: '700' },
};

const renderBlock = (n: HtmlElement, ctx: Ctx, key: string): React.ReactNode => {
  const c = ctx.theme.colors;
  const h = HEADING_SCALE[n.tag];
  if (h) {
    const size = Math.round(ctx.size * h.scale);
    if (hasBlockDescendant(n)) return <View key={key} style={styles.heading}>{renderFlow(n.children, ctx, key)}</View>;
    return (
      <Paragraph
        key={key}
        nodes={n.children}
        ctx={ctx}
        style={{ fontSize: size, lineHeight: Math.round(size * 1.3), fontWeight: h.weight, color: c.text, fontStyle: 'normal', ...styles.heading }}
      />
    );
  }
  switch (n.tag) {
    case 'p':
      return <View key={key} style={styles.p}>{renderFlow(n.children, ctx, key)}</View>;
    case 'ul':
    case 'ol':
      return <HtmlList key={key} node={n} ctx={ctx} path={key} />;
    case 'li':
      return <HtmlList key={key} node={{ ...n, tag: 'ul', children: [n] }} ctx={ctx} path={key} />;
    case 'blockquote':
      return (
        <View key={key} style={[styles.quote, { borderLeftColor: c.borderStrong }]}>
          {renderFlow(n.children, { ...ctx, quote: true }, key)}
        </View>
      );
    case 'img':
      return <HtmlImage key={key} node={n} ctx={ctx} />;
    case 'hr':
      return <View key={key} style={[styles.hr, { borderTopColor: c.border }]} />;
    case 'pre':
      return (
        <ScrollView key={key} horizontal style={[styles.pre, { backgroundColor: c.surfaceSunken }]} showsHorizontalScrollIndicator={false}>
          <Text style={[baseText(ctx), { fontFamily: MONO, fontSize: ctx.size * 0.9 }]}>{renderInline(n.children, ctx, key, true)}</Text>
        </ScrollView>
      );
    case 'table':
      return <HtmlTable key={key} node={n} ctx={ctx} path={key} />;
    case 'dd':
      return <View key={key} style={styles.dd}>{renderFlow(n.children, ctx, key)}</View>;
    case 'dt':
      return <View key={key}>{renderFlow([{ type: 'element', tag: 'strong', attrs: {}, children: n.children }], ctx, key)}</View>;
    case 'figcaption':
    case 'caption':
      return (
        <Text key={key} style={[baseText(ctx), styles.caption, { color: c.textTertiary }]}>
          {collapseWhitespace(textContent(n.children)).trim()}
        </Text>
      );
    default:
      // div, section, article, figure, header, footer, … — a plain container.
      return <View key={key}>{renderFlow(n.children, ctx, key)}</View>;
  }
};

const HtmlList = ({ node, ctx, path }: { node: HtmlElement; ctx: Ctx; path: string }): React.JSX.Element => {
  const ordered = node.tag === 'ol';
  const start = ordered ? parseInt(node.attrs.start ?? '1', 10) || 1 : 1;
  const inner = { ...ctx, listDepth: ctx.listDepth + 1 };
  let index = 0;
  return (
    <View style={ctx.listDepth === 0 ? styles.list : styles.nestedList}>
      {node.children.map((child, i) => {
        const k = `${path}.${i}`;
        if (child.type === 'element' && child.tag === 'li') {
          const marker = ordered ? `${start + index}.` : ctx.listDepth === 0 ? '•' : '◦';
          index += 1;
          return (
            <View key={k} style={styles.li}>
              <Text style={[baseText(ctx), styles.marker]}>{marker}</Text>
              <View style={styles.liBody}>{renderFlow(child.children, inner, k)}</View>
            </View>
          );
        }
        if (child.type === 'text' && !child.text.trim()) return null;
        return <View key={k}>{renderFlow([child], inner, k)}</View>;
      })}
    </View>
  );
};

const HtmlImage = ({ node, ctx }: { node: HtmlElement; ctx: Ctx }): React.JSX.Element | null => {
  const uri = resolveMediaUrl(node.attrs.src, ORIGIN);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const onLayout = useCallback((e: LayoutChangeEvent) => setBoxWidth(e.nativeEvent.layout.width), []);
  if (!uri || failed) return null;
  const ratio = natural ? natural.w / natural.h : attrAspectRatio(node.attrs) ?? 16 / 9;
  // `max-width: 100%` — a small image keeps its own size, a large one fits.
  const width = boxWidth ? Math.min(boxWidth, natural?.w ?? boxWidth) : 0;
  const alt = node.attrs.alt || undefined;
  const image = (
    <Image
      source={{ uri }}
      accessibilityLabel={alt}
      accessible={!!alt}
      resizeMode="cover"
      onLoad={(e) => {
        const s = e.nativeEvent.source;
        if (s && s.width > 0 && s.height > 0) setNatural({ w: s.width, h: s.height });
      }}
      onError={() => setFailed(true)}
      style={[styles.img, width ? { width, height: width / ratio } : { width: '100%', aspectRatio: ratio }]}
    />
  );
  return (
    <View onLayout={onLayout} style={styles.imgBox}>
      {ctx.href ? (
        <Pressable accessibilityRole="link" accessibilityLabel={alt} onPress={() => ctx.onLink(ctx.href as string)}>
          {image}
        </Pressable>
      ) : (
        image
      )}
    </View>
  );
};

/** Rows of a table, wherever they sit (thead / tbody / tfoot or directly). */
const tableRows = (table: HtmlElement): HtmlElement[] => {
  const rows: HtmlElement[] = [];
  const walk = (nodes: readonly HtmlNode[]): void => {
    for (const n of nodes) {
      if (n.type !== 'element') continue;
      if (n.tag === 'tr') rows.push(n);
      else if (n.tag === 'thead' || n.tag === 'tbody' || n.tag === 'tfoot') walk(n.children);
    }
  };
  walk(table.children);
  return rows;
};

const HtmlTable = ({ node, ctx, path }: { node: HtmlElement; ctx: Ctx; path: string }): React.JSX.Element => {
  const c = ctx.theme.colors;
  const rows = tableRows(node);
  const caption = node.children.find((n): n is HtmlElement => n.type === 'element' && n.tag === 'caption');
  return (
    <View style={styles.tableBox}>
      {caption ? renderBlock(caption, ctx, `${path}.cap`) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View style={[styles.table, { borderColor: c.border }]}>
          {rows.map((tr, r) => (
            <View key={`${path}.tr${r}`} style={styles.tr}>
              {tr.children
                .filter((cell): cell is HtmlElement => cell.type === 'element' && (cell.tag === 'td' || cell.tag === 'th'))
                .map((cell, ci) => (
                  <View key={`${path}.tr${r}.${ci}`} style={[styles.cell, { borderColor: c.border }]}>
                    {cell.tag === 'th'
                      ? renderFlow([{ type: 'element', tag: 'strong', attrs: {}, children: cell.children }], ctx, `${path}.${r}.${ci}`)
                      : renderFlow(cell.children, ctx, `${path}.${r}.${ci}`)}
                  </View>
                ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
};

export const HtmlContent = ({ html, onInternalLink, size = 14, testID }: HtmlContentProps): React.JSX.Element => {
  const theme = useTheme();
  const nodes = useMemo(() => parseHtml(html), [html]);

  const onLink = useCallback(
    (href: string) => {
      // With the web origin, a full link to this platform's own site
      // (https://…/plans) opens its screen here, not the browser.
      const target = classifyLink(href, { webOrigin: ORIGIN, appScheme: APP_SCHEME });
      if (target.kind === 'internal') {
        if (onInternalLink) onInternalLink(target.path);
        else if (target.path.startsWith('/')) void Linking.openURL(`${ORIGIN}${target.path}`).catch(() => undefined);
      } else if (target.kind === 'external') {
        void Linking.openURL(target.url).catch(() => undefined);
      }
    },
    [onInternalLink],
  );

  const ctx: Ctx = { theme, size, onLink, href: null, quote: false, listDepth: 0 };
  return <View testID={testID}>{renderFlow(nodes, ctx, 'h')}</View>;
};

const styles = StyleSheet.create({
  heading: { marginTop: 12, marginBottom: 6 },
  p: { marginBottom: 10 },
  list: { marginBottom: 10, paddingLeft: 6 },
  nestedList: { paddingLeft: 4 },
  li: { flexDirection: 'row', marginVertical: 2 },
  marker: { width: 20, textAlign: 'left' },
  liBody: { flex: 1, minWidth: 0 },
  quote: { borderLeftWidth: 3, paddingLeft: 12, marginVertical: 10 },
  imgBox: { marginVertical: 10 },
  img: { borderRadius: 8 },
  hr: { borderTopWidth: 1, marginVertical: 16 },
  pre: { borderRadius: 8, padding: 10, marginBottom: 10 },
  tableBox: { marginVertical: 10 },
  table: { borderLeftWidth: 1, borderTopWidth: 1 },
  tr: { flexDirection: 'row' },
  cell: { minWidth: 110, maxWidth: 260, paddingHorizontal: 10, paddingVertical: 6, borderRightWidth: 1, borderBottomWidth: 1 },
  dd: { marginLeft: 20 },
  caption: { fontSize: 12, marginTop: 4 },
});
