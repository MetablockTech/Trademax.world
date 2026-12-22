import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useShallow } from 'zustand/react/shallow';

import { BrokerInfoSheet } from '@/components/brokers/BrokerInfoSheet';
import { BrokerLogo } from '@/components/brokers/BrokerLogo';
import { MtBackButton, MtToolbar } from '@/components/brokers/MtToolbar';
import { domainOf, useMtInk, type MtInk } from '@/components/brokers/mtInk';
import { Banner, EmptyState, LoadingView } from '@/components/common/Feedback';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { InfoIcon, SearchIcon } from '@/components/common/MenuIcons';
import { Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import { useKeyboard } from '@/hooks/useKeyboard';
import type { MoreStackParamList } from '@/navigation/types';
import { useBrokerStore } from '@/store/brokerStore';
import type { Broker } from '@/types/broker';
import { catalogueRows, type BrokerGroupId, type CatalogueRow } from '@/utils/brokerGroups';

type Props = NativeStackScreenProps<MoreStackParamList, 'BrokerCatalogue'>;

/**
 * Brokers — the brokers available to link, drawn as MetaTrader 5 draws its
 * own "+" screen.
 *
 * ── THE LAYOUT IS MetaTrader's, ON PURPOSE ────────────────────────────
 * A "Find broker" field on a rule, then the brokers in three groups —
 * Forex, Indian, Crypto — each a row that opens to its brokers (see
 * utils/brokerGroups). A broker row: logo, name in
 * bold, identity in link blue, and an (i) for the company's details; the
 * search hint and the caution about regulation below the list; and a bar
 * pinned at the bottom for the broker that is not there.
 *
 * Every control does something real. A row opens that broker's login form,
 * (i) opens what the catalogue knows about it and its website, and "Can't
 * find your broker?" opens the helpdesk — the catalogue is what an admin
 * enabled for this account, so support is exactly who can add one.
 * MetaTrader's QR scanner is left out: there is no QR login here, and an icon
 * that does nothing is a dummy.
 *
 * The blue line is the broker's website domain. MetaTrader prints the legal
 * company there; the catalogue carries no legal name, and the domain is the
 * nearest true statement of which company this is.
 * ──────────────────────────────────────────────────────────────────────
 */
export const BrokerCatalogueScreen = ({ navigation }: Props): React.JSX.Element => {
  const ink = useMtInk();
  const keyboard = useKeyboard();

  const catalogue = useBrokerStore(useShallow((s) => s.brokers));
  const connections = useBrokerStore(useShallow((s) => s.connections));
  const loading = useBrokerStore((s) => s.loading);
  const gate = useBrokerStore((s) => s.gate);
  const error = useBrokerStore((s) => s.error);

  const [query, setQuery] = useState('');
  const [infoFor, setInfoFor] = useState<Broker | null>(null);
  /** The groups the trader has opened — all closed at first, so the three fit on one screen. */
  const [openGroups, setOpenGroups] = useState<ReadonlySet<BrokerGroupId>>(new Set());

  const toggleGroup = useCallback((id: BrokerGroupId) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // A disconnected row is kept server-side for its audit trail only — the
  // trader removed that account, so it is not "Linked" any more.
  const connectedCodes = useMemo(
    () => new Set(
      connections.filter((c) => c.status !== 'DISCONNECTED').map((c) => c.broker.toUpperCase()),
    ),
    [connections],
  );

  /**
   * Matches on the NAME, the CODE and the website DOMAIN.
   *
   * A trader looking for "Exness" types that; one who has read the account
   * number on a statement may type the code; one who only remembers the site
   * types that. Matching one of the three would fail the others with "no
   * matches" for a broker that is right there.
   */
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return catalogue;
    return catalogue.filter(
      (b) =>
        b.name.toLowerCase().includes(q)
        || b.code.toLowerCase().includes(q)
        || (domainOf(b.website) ?? '').toLowerCase().includes(q),
    );
  }, [catalogue, query]);

  const open = useCallback(
    (code: string) => navigation.navigate('ConnectBroker', { broker: code }),
    [navigation],
  );

  const searching = query.trim().length > 0;
  const rows = useMemo(() => catalogueRows(results, openGroups, searching), [results, openGroups, searching]);

  return (
    <Screen edges={['top']} style={{ backgroundColor: ink.page }}>
      <MtToolbar ink={ink} title="Brokers" left={<MtBackButton ink={ink} onPress={navigation.goBack} />} />

      {/* ── Find broker: an icon, then the field on a rule ───────────── */}
      <View style={styles.searchRow}>
        <View style={styles.searchIcon}>
          <SearchIcon color={ink.iconMuted} />
        </View>
        <View style={[styles.searchField, { borderBottomColor: ink.divider }]}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Find broker"
            placeholderTextColor={ink.iconMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            style={[styles.searchInput, { color: ink.text }]}
          />
        </View>
      </View>

      {error ? <Banner message={error.message} tone="danger" /> : null}

      <KeyboardAvoider>
        {loading && catalogue.length === 0 ? (
          <LoadingView label="Loading brokers" />
        ) : (
          <FlatList
            data={rows}
            keyExtractor={(item: CatalogueRow) => item.key}
            renderItem={({ item }) =>
              item.kind === 'group' ? (
                <GroupRow row={item} ink={ink} onToggle={toggleGroup} />
              ) : (
                <BrokerRow
                  broker={item.broker}
                  linked={connectedCodes.has(item.broker.code.toUpperCase())}
                  ink={ink}
                  onPress={open}
                  onInfo={setInfoFor}
                />
              )
            }
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              catalogue.length === 0 ? (
                <EmptyState
                  title="No brokers available"
                  message={
                    gate === 'ok'
                      ? 'Nothing is enabled for your account yet. Support can tell you which brokers are available to you.'
                      : 'The broker terminal is not available on your account.'
                  }
                />
              ) : null
            }
            ListFooterComponent={
              catalogue.length > 0 ? (
                <View style={styles.footer}>
                  {!searching || results.length === 0 ? (
                    <>
                      <FindCompanyArt color={ink.iconMuted} />
                      <AppText style={[styles.hint, { color: ink.muted }]}>
                        {searching
                          ? `No broker matches “${query.trim()}”`
                          : 'Use search to find a company'}
                      </AppText>
                    </>
                  ) : null}
                  <AppText style={[styles.caution, { color: ink.iconMuted }]}>
                    These are the brokerage companies enabled for your account, and some may not be
                    regulated in your country. Exercise caution and responsibility before opening an
                    account with any of them.
                  </AppText>
                  <AppText style={[styles.caution, { color: ink.iconMuted }]}>
                    Each company&apos;s details and website are under its (i) — use them to research
                    its regulatory status and services. Your login is sent to the broker and never
                    stored here in readable form.
                  </AppText>
                </View>
              ) : null
            }
          />
        )}

        {/* Pinned, as MetaTrader pins it — but out of the way while typing,
            when the keyboard is the bottom of the screen. */}
        {keyboard.visible ? null : (
          <Pressable
            onPress={() => navigation.navigate('Helpdesk')}
            accessibilityRole="button"
            accessibilityLabel="Can't find your broker? Ask support to enable it."
            style={({ pressed }) => [
              styles.missingBar,
              { backgroundColor: pressed ? ink.cardPressed : ink.card },
            ]}
          >
            <AppText style={[styles.missingText, { color: ink.text }]} weight="700">
              CAN&apos;T FIND YOUR BROKER?
            </AppText>
          </Pressable>
        )}
      </KeyboardAvoider>

      <BrokerInfoSheet
        broker={infoFor}
        linked={infoFor ? connectedCodes.has(infoFor.code.toUpperCase()) : false}
        onClose={() => setInfoFor(null)}
        onConnect={open}
      />
    </Screen>
  );
};

/**
 * One broker: logo, name in bold, domain in link blue, (i) at the right.
 * The rule under it starts at the text, not at the logo, as MetaTrader draws
 * it — so the logos read as one column.
 */
const BrokerRow = React.memo(function BrokerRow({
  broker,
  linked,
  ink,
  onPress,
  onInfo,
}: {
  broker: Broker;
  linked: boolean;
  ink: MtInk;
  onPress: (code: string) => void;
  onInfo: (broker: Broker) => void;
}) {
  const domain = domainOf(broker.website) ?? broker.code;

  return (
    <Pressable
      onPress={() => onPress(broker.code)}
      android_ripple={{ color: ink.cardPressed }}
      style={styles.row}
      accessibilityRole="button"
      accessibilityLabel={`${broker.name}. ${linked ? 'Already linked — update the login.' : 'Connect.'}`}
    >
      <BrokerLogo code={broker.code} name={broker.name} website={broker.website} size={42} radius={3} />

      <View style={[styles.rowBody, { borderBottomColor: ink.divider }]}>
        <View style={styles.rowText}>
          <AppText style={[styles.rowName, { color: ink.text }]} weight="700" numberOfLines={1}>
            {broker.name}
          </AppText>
          <AppText style={styles.rowLink} numberOfLines={1}>
            <AppText style={[styles.rowLink, { color: ink.link }]}>{domain}</AppText>
            {/* Tapping a linked broker updates the existing login rather
                than adding a second one — say so before the tap. */}
            {linked ? <AppText style={[styles.rowLink, { color: ink.muted }]}>{'  ·  Linked'}</AppText> : null}
          </AppText>
        </View>

        <Pressable
          onPress={() => onInfo(broker)}
          accessibilityRole="button"
          accessibilityLabel={`About ${broker.name}`}
          hitSlop={12}
          style={({ pressed }) => [styles.info, { opacity: pressed ? 0.5 : 1 }]}
        >
          <InfoIcon color={ink.iconMuted} />
        </Pressable>
      </View>
    </Pressable>
  );
});

/**
 * A group: its name, what it trades, how many brokers, and a chevron that
 * turns when it opens. A card-coloured band, so the groups read as headings
 * over the brokers they open to.
 */
const GroupRow = React.memo(function GroupRow({
  row,
  ink,
  onToggle,
}: {
  row: Extract<CatalogueRow, { kind: 'group' }>;
  ink: MtInk;
  onToggle: (id: BrokerGroupId) => void;
}) {
  return (
    <Pressable
      onPress={() => onToggle(row.id)}
      android_ripple={{ color: ink.cardPressed }}
      style={({ pressed }) => [
        styles.group,
        { backgroundColor: pressed ? ink.cardPressed : ink.card, borderBottomColor: ink.divider },
      ]}
      accessibilityRole="button"
      accessibilityState={{ expanded: row.open }}
      accessibilityLabel={`${row.label} brokers, ${row.count}. ${row.open ? 'Close' : 'Open'}.`}
    >
      <View style={styles.rowText}>
        <AppText style={[styles.groupName, { color: ink.text }]} weight="700">
          {row.label}
        </AppText>
        <AppText style={[styles.groupNote, { color: ink.muted }]} numberOfLines={1}>
          {row.note}
        </AppText>
      </View>
      <AppText style={[styles.groupCount, { color: ink.muted }]} weight="600">
        {row.count}
      </AppText>
      <AppText style={[styles.groupChevron, { color: ink.iconMuted }]}>{row.open ? '⌃' : '⌄'}</AppText>
    </Pressable>
  );
});

/** The "search for a company" picture under the list: lines of a page and a magnifier. */
const FindCompanyArt = ({ color }: { color: string }): React.JSX.Element => (
  <Svg width={104} height={70} viewBox="0 0 104 70" fill="none">
    <Rect x="0" y="4" width="26" height="8" fill={color} />
    <Rect x="0" y="26" width="26" height="8" fill={color} />
    <Rect x="0" y="54" width="52" height="8" fill={color} />
    <Circle cx="66" cy="28" r="20" stroke={color} strokeWidth={8} />
    <Path d="M80 43l20 21" stroke={color} strokeWidth={9} strokeLinecap="square" />
  </Svg>
);

/**
 * Sized against MetaTrader, not against this app's shared scale — that tops
 * out at 13px body text, which suits a quote table and not a list read once,
 * slowly, while deciding where to send real money.
 */
const TYPE = {
  search: 19,
  name: 18,
  link: 16,
  hint: 19,
  caution: 15,
  bar: 17,
} as const;

const styles = StyleSheet.create({
  // Measured off MetaTrader: magnifier ~24pt from the edge, the rule from
  // ~52pt, the typed text from ~61pt.
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 18,
    paddingRight: 8,
    height: 64,
  },
  searchIcon: { width: 30, alignItems: 'center' },
  // A rule under the field rather than a filled box — MetaTrader's search is
  // a line, and a box reads as a form to fill in rather than a place to type.
  searchField: {
    flex: 1,
    marginLeft: 6,
    alignSelf: 'stretch',
    justifyContent: 'center',
    borderBottomWidth: 1,
  },
  searchInput: { fontSize: TYPE.search, paddingVertical: 8, paddingHorizontal: 8 },
  listContent: { paddingBottom: 24, flexGrow: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
  },
  rowBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 17,
    paddingVertical: 13,
    paddingRight: 8,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  rowText: { flex: 1, gap: 4 },
  rowName: { fontSize: TYPE.name, lineHeight: 23 },
  rowLink: { fontSize: TYPE.link, lineHeight: 21 },
  info: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  group: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 18,
    paddingRight: 16,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth * 2,
  },
  groupName: { fontSize: TYPE.name + 1, lineHeight: 24 },
  groupNote: { fontSize: TYPE.link - 1, lineHeight: 20 },
  groupCount: { fontSize: TYPE.link },
  groupChevron: { fontSize: 22, width: 22, textAlign: 'center' },
  footer: { alignItems: 'center', paddingHorizontal: 18, paddingTop: 56, gap: 22 },
  hint: { fontSize: TYPE.hint, textAlign: 'center', marginTop: 8 },
  caution: { fontSize: TYPE.caution, lineHeight: 20, textAlign: 'center' },
  missingBar: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  missingText: { fontSize: TYPE.bar, letterSpacing: 0.4 },
});
