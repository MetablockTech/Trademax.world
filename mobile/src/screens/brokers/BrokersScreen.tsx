import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { adaptBrokerEvent, brokerApi } from '@/api/broker.api';
import { BrokerAccountSheet } from '@/components/brokers/BrokerAccountSheet';
import { BrokerLogo } from '@/components/brokers/BrokerLogo';
import { BrokerOrderBook } from '@/components/brokers/BrokerOrderBook';
import { BrokerOrderPad } from '@/components/brokers/BrokerOrderPad';
import { BrokerPortfolio } from '@/components/brokers/BrokerPortfolio';
import { MtToolbar, MtToolbarButton } from '@/components/brokers/MtToolbar';
import { useMtInk, type MtInk } from '@/components/brokers/mtInk';
import { Button } from '@/components/common/Button';
import { Segmented } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import {
  AlertIcon,
  CertificateIcon,
  InfoIcon,
  KebabIcon,
  PlusIcon,
} from '@/components/common/MenuIcons';
import { Screen } from '@/components/common/Screen';
import { AppText } from '@/components/common/Text';
import type { MoreStackParamList } from '@/navigation/types';
import {
  selectBrokerByCode,
  selectBrokerError,
  selectBrokerGate,
  selectBrokerGateMessage,
  selectBrokerLoading,
  selectBrokerRefreshing,
  selectFundsFor,
  selectIsBrokerPending,
  useBrokerStore,
} from '@/store/brokerStore';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import type { BrokerConnection, BrokerGate } from '@/types/broker';
import {
  accountAmount,
  accountBroker,
  accountLine,
  accountRibbon,
  accountStatus,
  accountTitle,
} from '@/utils/brokerAccount';
import { canTakeOrders } from '@/utils/brokerRouting';
import { orderEventToast, streamFailedText } from '@/utils/brokerTerminal';
import { EMPTY } from '@/utils/format';
import { wsManager } from '@/websocket/WebSocketManager';

/**
 * Accounts — the trader's linked broker accounts, drawn as MetaTrader 5
 * draws its own Accounts screen.
 *
 * ── THE LAYOUT IS MetaTrader's, ON PURPOSE ────────────────────────────
 * The active account sits alone in a large centred card; every other
 * account follows under "Connect to:" as a card with the logo on the left.
 * The asymmetry is the point: "which account am I trading" is the question
 * this screen exists to answer, and shape answers it before any label is
 * read. Traders arriving from MetaTrader read this screen without learning
 * it.
 *
 * Every control on it does something real. The header's certificate
 * re-verifies the active login, "+" links another broker, "⋮" and each
 * card's (i) open that account's details and actions, and the bell opens
 * price alerts. MetaTrader's QR code is left out: there is no QR login
 * here, and an icon that does nothing is a dummy.
 *
 * ── AN EMPTY LIST IS NEVER JUST AN EMPTY LIST (§ gates) ───────────────
 * Four server answers end with nothing to show and only one of them is
 * the trader's to fix. `gate` (resolved once in brokerStore) tells them
 * apart, and each gets its own title and sentence. When accounts are
 * already on screen the gate degrades to a banner instead of replacing
 * them — the preservation rule from positionsStore applies to the UI too.
 * ──────────────────────────────────────────────────────────────────────
 */

/** 'BrokerAccounts' is this screen with the accounts alone ("Manage accounts"). */
type Props = NativeStackScreenProps<MoreStackParamList, 'Brokers' | 'BrokerAccounts'>;

const GATE_TITLE: Record<BrokerGate, string> = {
  ok: '',
  module_disabled: 'Broker connections are off',
  access_denied: 'Not enabled for your account',
  not_allowlisted: 'No brokers enabled yet',
  unavailable: 'Broker list unavailable',
};

/**
 * The Broker Terminal's tabs: Trade (order
 * pad + order book), Portfolio (funds, positions, holdings) and the linked
 * accounts — this screen's own MetaTrader Accounts view.
 */
type TerminalTab = 'trade' | 'portfolio' | 'accounts';

const TABS: readonly { value: TerminalTab; label: string }[] = [
  { value: 'trade', label: 'Trade' },
  { value: 'portfolio', label: 'Portfolio' },
  { value: 'accounts', label: 'Accounts' },
];

const TAB_TITLE: Record<TerminalTab, string> = {
  trade: 'Trade',
  portfolio: 'Portfolio',
  accounts: 'Accounts',
};

/** The MetaTrader palette, shared with the Brokers screen (see mtInk). */
type Ink = MtInk;

/**
 * Sized against MetaTrader, not against this app's shared scale — that tops
 * out at 13px body text, which suits a quote table and not a screen read
 * once, carefully, to decide where real money goes.
 */
const TYPE = {
  name: 18,
  broker: 16,
  line: 15,
  heroBalance: 25,
  cardBalance: 23,
  section: 16,
  ribbon: 11,
} as const;

export const BrokersScreen = ({ navigation, route }: Props): React.JSX.Element => {
  const ink = useMtInk();

  // A trader who disconnected an account removed it; the server keeps the
  // row only for its audit trail, so it is not listed.
  const connections = useBrokerStore(
    useShallow((s) => s.connections.filter((c) => c.status !== 'DISCONNECTED')),
  );
  const catalogueSize = useBrokerStore((s) => s.brokers.length);

  const gate = useBrokerStore(selectBrokerGate);
  const gateMessage = useBrokerStore(selectBrokerGateMessage);
  const loading = useBrokerStore(selectBrokerLoading);
  const refreshing = useBrokerStore(selectBrokerRefreshing);
  const error = useBrokerStore(selectBrokerError);

  const load = useBrokerStore((s) => s.load);
  const loadFunds = useBrokerStore((s) => s.loadFunds);
  const setDefault = useBrokerStore((s) => s.setDefault);
  const verify = useBrokerStore((s) => s.verify);
  const showToast = useToastStore((s) => s.show);

  /**
   * The account whose details sheet is open — by id, and read back from the
   * live list, so a verify that changes its status shows the new status, and
   * a disconnect that removes it closes the sheet.
   */
  const [sheetId, setSheetId] = useState<string | null>(null);
  const openSheet = useCallback((connection: BrokerConnection) => setSheetId(connection.id), []);

  useEffect(() => {
    void load();
  }, [load]);

  const active = connections.find((c) => c.isDefault) ?? null;
  const others = connections.filter((c) => c !== active);
  const sheetConnection = sheetId ? connections.find((c) => c.id === sheetId) ?? null : null;
  /** A primitive, so this subscription is identity-safe as it stands. */
  const activeName = useBrokerStore(
    (s) => (active ? s.brokers.find((b) => b.code === active.broker)?.name ?? active.broker : ''),
  );

  /**
   * Balances for every account that can answer, once per visit.
   *
   * MetaTrader shows a figure on every card — the active one live, the rest
   * "last known". Each is one read at the broker (for an MT login, a round
   * trip through MetaApi), fired together and landing card by card; a card
   * whose figure has not arrived shows a dash, never a zero.
   */
  const fundable = connections
    .filter((c) => canTakeOrders(c, Date.now()))
    .map((c) => c.broker)
    .join(',');
  useEffect(() => {
    if (!fundable) return;
    for (const code of fundable.split(',')) void loadFunds(code);
  }, [fundable, loadFunds]);

  const openReconnect = useCallback(
    (code: string) => navigation.navigate('ConnectBroker', { broker: code }),
    [navigation],
  );

  /**
   * Tapping another account switches to it — makes it the default, the
   * account every unqualified broker call runs against. One that cannot take
   * orders goes to its login form instead, as MetaTrader asks for the
   * password again.
   */
  const handleCardPress = useCallback(
    (connection: BrokerConnection) => {
      if (!canTakeOrders(connection, Date.now())) {
        openReconnect(connection.broker);
        return;
      }
      if (connection.isDefault) return;
      void setDefault(connection.broker);
    },
    [openReconnect, setDefault],
  );

  const verifyActive = useCallback(async () => {
    if (!active) return;
    const result = await verify(active.broker);
    if (!result) return; // a transport failure is shown by the error banner
    showToast(
      result.valid
        ? { tone: 'accent', title: `${activeName} login is valid` }
        : {
            tone: 'down',
            title: `${activeName} refused this login`,
            ...(result.reason ? { message: result.reason } : {}),
          },
    );
    if (result.valid) void loadFunds(active.broker);
  }, [active, activeName, verify, showToast, loadFunds]);

  const handleRefresh = useCallback(() => {
    void load({ refresh: true });
    if (fundable) for (const code of fundable.split(',')) void loadFunds(code);
  }, [load, loadFunds, fundable]);

  // ── The Broker Terminal's other two tabs (the web's Trade / Portfolio) ──
  // An admin can switch the terminal off for one client. Checked here as well
  // as by the server so the screen explains itself instead of failing calls.
  const brokerEnabled = useAuthStore((s) => s.user?.brokerTerminalEnabled) !== false;
  const tradable = active && canTakeOrders(active, Date.now()) ? active : null;
  const tradableCode = tradable?.broker ?? null;
  const tradableMarkets = useBrokerStore((s) =>
    tradableCode ? s.brokers.find((b) => b.code === tradableCode)?.markets ?? null : null,
  );
  // Opened as "Manage accounts": the accounts alone — no Trade or Portfolio
  // tab, those are the Broker Terminal's.
  const accountsOnly = route.name === 'BrokerAccounts';
  const [tab, setTab] = useState<TerminalTab>('accounts');
  // Open on Trade once an account that can take orders is known, as the web
  // terminal opens on its Trade tab — once only, so a trader who chose
  // Accounts is not moved off it by the next refresh, and never on the
  // accounts-only screen.
  const landedOnTrade = useRef(accountsOnly);
  useEffect(() => {
    if (!landedOnTrade.current && tradableCode) {
      landedOnTrade.current = true;
      setTab('trade');
    }
  }, [tradableCode]);
  /** Bumped by a placement, a cancel, a close or a live order event — the panels refetch. */
  const [refreshSignal, setRefreshSignal] = useState(0);
  const bump = useCallback(() => setRefreshSignal((n) => n + 1), []);

  // Ask for the broker's live stream once per broker. Best effort: a broker
  // without one answers not-supported and the panels poll. The accounts-only
  // screen has no panels to feed.
  const streamAsked = useRef(new Set<string>());
  useEffect(() => {
    if (accountsOnly || !tradableCode || streamAsked.current.has(tradableCode)) return;
    streamAsked.current.add(tradableCode);
    brokerApi.startStream(tradableCode).catch(() => {
      /* not supported, or already running */
    });
  }, [accountsOnly, tradableCode]);

  // Live order events: refetch, and speak only for fills and rejections. A
  // dead stream means a token to reconnect, so the accounts are re-read too.
  useEffect(() => {
    if (accountsOnly || !tradableCode) return undefined;
    return wsManager.subscribe('user:broker', (raw) => {
      const event = adaptBrokerEvent(raw);
      if (!event) return;
      if (event.type === 'order') {
        bump();
        const toast = orderEventToast(event.order);
        if (toast) showToast(toast);
      } else if (event.type === 'stream' && event.state === 'FAILED') {
        showToast({ tone: 'down', title: streamFailedText(event.broker) });
        void load({ refresh: true });
      }
    });
  }, [accountsOnly, tradableCode, bump, showToast, load]);

  const nothingLoaded = connections.length === 0 && catalogueSize === 0;
  /** A refusal, not a failure: there is nothing to retry and no list to show. */
  const blocked = nothingLoaded && gate !== 'ok' && gate !== 'unavailable';
  const failed = nothingLoaded && gate === 'unavailable' && error !== null;

  return (
    <Screen edges={['top']} style={{ backgroundColor: ink.page }}>
      {/* ── Toolbar: ☰ title · verify · + · ⋮ ───────────────────────────
          The account buttons belong to the Accounts tab; on Trade and
          Portfolio they would act on something not on screen. */}
      <MtToolbar ink={ink} title={TAB_TITLE[tab]} left={<DrawerButton color={ink.icon} wide />}>
        {tab === 'accounts' && brokerEnabled ? (
          <>
            {active && canTakeOrders(active, Date.now()) ? (
              <MtToolbarButton label="Verify the active login" onPress={() => void verifyActive()}>
                <CertificateIcon color={ink.icon} />
              </MtToolbarButton>
            ) : null}
            {blocked ? null : (
              <MtToolbarButton
                label="Add a broker account"
                onPress={() => navigation.navigate('BrokerCatalogue')}
              >
                <PlusIcon color={ink.icon} />
              </MtToolbarButton>
            )}
            {active ? (
              <MtToolbarButton label="Active account options" onPress={() => openSheet(active)}>
                <KebabIcon color={ink.icon} />
              </MtToolbarButton>
            ) : null}
          </>
        ) : null}
      </MtToolbar>

      {!brokerEnabled ? (
        // The admin's per-client switch — the web's words.
        <EmptyState
          title="Broker Terminal isn’t enabled"
          message="Connecting your own broker isn’t available on this account. Contact support if you think you should have access."
        />
      ) : (
        <>
          {/* The web terminal's tabs. Not offered while the server refuses
              the whole module — there is nothing behind them to show — nor
              on the accounts-only screen. */}
          {blocked || accountsOnly ? null : (
            <View style={styles.tabs}>
              <Segmented options={TABS} value={tab} onChange={setTab} />
            </View>
          )}

          {tab === 'accounts' || blocked ? (
            <>
              {/* The accounts survived a gate the catalogue did not. Say why — but
                  do not take them off the screen to say it. */}
              {gate !== 'ok' && !blocked && !failed ? <Banner message={gateMessage} tone="warning" /> : null}

              {/* A failed switch, verify or disconnect. The accounts stay on screen;
                  without this the card simply did not change, which reads as the tap
                  not registering. */}
              {error && !blocked && !failed ? <Banner message={error.message} tone="danger" /> : null}

              {loading && nothingLoaded ? (
                <LoadingView label="Loading accounts" />
              ) : blocked ? (
                <EmptyState title={GATE_TITLE[gate]} message={gateMessage} />
              ) : failed && error ? (
                // Retry offered unconditionally: ErrorView only draws its own button
                // for errors it deems retryable, and a rate-limited first load is not
                // one — yet this branch replaced the list that owned pull-to-refresh.
                <>
                  <ErrorView error={error} onRetry={() => void load()} />
                  <View style={styles.retryRow}>
                    <Button label="Try again" onPress={() => void load()} variant="secondary" size="sm" />
                  </View>
                </>
              ) : (
                <ScrollView
                  contentContainerStyle={styles.content}
                  refreshControl={
                    <RefreshControl
                      refreshing={refreshing}
                      onRefresh={handleRefresh}
                      tintColor={ink.link}
                      colors={[ink.link]}
                    />
                  }
                >
                  {active ? (
                    <ActiveAccountCard
                      connection={active}
                      ink={ink}
                      onPress={handleCardPress}
                      onBell={() => navigation.navigate('Alerts')}
                    />
                  ) : null}

                  {others.length > 0 ? (
                    <>
                      <AppText style={[styles.section, { color: ink.muted }]}>Connect to:</AppText>
                      {others.map((connection) => (
                        <AccountCard
                          key={connection.id}
                          connection={connection}
                          ink={ink}
                          onPress={handleCardPress}
                          onInfo={openSheet}
                        />
                      ))}
                    </>
                  ) : null}

                  {connections.length === 0 ? (
                    // A trader with nothing linked must not land somewhere blank —
                    // the empty state points at the "+".
                    <EmptyState
                      title={gate === 'ok' ? 'No broker account yet' : GATE_TITLE[gate]}
                      message={
                        gate === 'ok'
                          ? "Tap + to pick a broker and link your account. Orders sent there use your own funds at that broker, not this platform's wallet."
                          : gateMessage
                      }
                    />
                  ) : null}
                </ScrollView>
              )}
            </>
          ) : !tradableCode ? (
            // Nothing that can take orders — the web's nudge to Connections.
            <EmptyState
              title="Connect a broker to start trading"
              message="Link your broker account under Accounts, or reconnect one whose login has expired — it takes a minute."
              actionLabel="Go to Accounts"
              onAction={() => setTab('accounts')}
            />
          ) : tab === 'trade' ? (
            <KeyboardAvoider>
              <ScrollView
                contentContainerStyle={styles.content}
                keyboardShouldPersistTaps="handled"
                refreshControl={
                  <RefreshControl refreshing={false} onRefresh={bump} tintColor={ink.link} colors={[ink.link]} />
                }
              >
                <BrokerOrderPad ink={ink} broker={tradableCode} markets={tradableMarkets} onPlaced={bump} />
                <BrokerOrderBook
                  ink={ink}
                  broker={tradableCode}
                  markets={tradableMarkets}
                  refreshSignal={refreshSignal}
                  onChanged={bump}
                />
              </ScrollView>
            </KeyboardAvoider>
          ) : (
            <ScrollView
              contentContainerStyle={styles.content}
              refreshControl={
                <RefreshControl refreshing={false} onRefresh={bump} tintColor={ink.link} colors={[ink.link]} />
              }
            >
              <BrokerPortfolio
                ink={ink}
                broker={tradableCode}
                markets={tradableMarkets}
                refreshSignal={refreshSignal}
                onChanged={bump}
              />
            </ScrollView>
          )}
        </>
      )}

      <BrokerAccountSheet
        connection={sheetConnection}
        onClose={() => setSheetId(null)}
        onReconnect={openReconnect}
      />
    </Screen>
  );
};

// ── Pieces ─────────────────────────────────────────────────────────────

/** The diagonal band across a card's top-left corner — MetaTrader's "Readonly". */
const Ribbon = ({ label, ink }: { label: string; ink: Ink }): React.JSX.Element => (
  <View pointerEvents="none" style={[styles.ribbon, { backgroundColor: ink.ribbon }]}>
    <AppText style={styles.ribbonText} weight="600" numberOfLines={1}>
      {label}
    </AppText>
  </View>
);

/** Card data that each card subscribes to on its own, so one balance landing re-renders one card. */
const useAccountData = (connection: BrokerConnection) => {
  const brokerSelector = useMemo(() => selectBrokerByCode(connection.broker), [connection.broker]);
  const fundsSelector = useMemo(() => selectFundsFor(connection.broker), [connection.broker]);
  const pendingSelector = useMemo(() => selectIsBrokerPending(connection.broker), [connection.broker]);
  return {
    broker: useBrokerStore(brokerSelector),
    funds: useBrokerStore(fundsSelector),
    pending: useBrokerStore(pendingSelector),
  };
};

/** The account being traded: centred, logo on top, balance in white. */
const ActiveAccountCard = ({
  connection,
  ink,
  onPress,
  onBell,
}: {
  connection: BrokerConnection;
  ink: Ink;
  onPress: (connection: BrokerConnection) => void;
  onBell: () => void;
}): React.JSX.Element => {
  const { broker, funds, pending } = useAccountData(connection);
  const live = canTakeOrders(connection, Date.now());
  const ribbon = accountRibbon(connection, funds ? funds.tradeAllowed : null);

  return (
    <Pressable
      onPress={() => onPress(connection)}
      disabled={pending}
      accessibilityRole="button"
      accessibilityLabel={`Active account, ${accountTitle(connection, broker)}`}
      style={({ pressed }) => [
        styles.card,
        styles.hero,
        { backgroundColor: pressed && !live ? ink.cardPressed : ink.card, opacity: pending ? 0.55 : 1 },
      ]}
    >
      {ribbon ? <Ribbon label={ribbon} ink={ink} /> : null}

      <BrokerLogo
        code={connection.broker}
        name={broker?.name}
        website={broker?.website}
        size={52}
        radius={5}
      />
      <AppText
        style={[styles.heroName, { color: ink.text }]}
        weight="700"
        numberOfLines={1}
      >
        {accountTitle(connection, broker)}
      </AppText>
      <AppText style={[styles.heroBroker, { color: ink.link }]} numberOfLines={1}>
        {accountBroker(connection, broker)}
      </AppText>
      <AppText style={[styles.heroLine, styles.heroLineFirst, { color: ink.muted }]} numberOfLines={1}>
        {accountLine(connection, broker)}
      </AppText>
      <AppText
        style={[styles.heroLine, { color: live ? ink.muted : ink.danger }]}
        numberOfLines={1}
      >
        {pending ? 'Working…' : accountStatus(connection)}
      </AppText>
      <AppText style={[styles.heroBalance, { color: ink.text }]} numeric numberOfLines={1}>
        {funds ? `${accountAmount(funds.totalBalance)} ${funds.currency}` : EMPTY}
      </AppText>

      <Pressable
        onPress={onBell}
        accessibilityRole="button"
        accessibilityLabel="Price alerts"
        hitSlop={10}
        style={({ pressed }) => [styles.cornerIcon, { opacity: pressed ? 0.5 : 1 }]}
      >
        <AlertIcon color={ink.iconMuted} />
      </Pressable>
    </Pressable>
  );
};

/** Every other account: logo left, balance "last known", (i) for details. */
const AccountCard = ({
  connection,
  ink,
  onPress,
  onInfo,
}: {
  connection: BrokerConnection;
  ink: Ink;
  onPress: (connection: BrokerConnection) => void;
  onInfo: (connection: BrokerConnection) => void;
}): React.JSX.Element => {
  const { broker, funds, pending } = useAccountData(connection);
  const live = canTakeOrders(connection, Date.now());
  const ribbon = accountRibbon(connection, funds ? funds.tradeAllowed : null);

  return (
    <Pressable
      onPress={() => onPress(connection)}
      disabled={pending}
      accessibilityRole="button"
      accessibilityLabel={`${accountTitle(connection, broker)}. ${live ? 'Tap to make active.' : 'Tap to reconnect.'}`}
      style={({ pressed }) => [
        styles.card,
        styles.row,
        { backgroundColor: pressed ? ink.cardPressed : ink.card, opacity: pending ? 0.55 : 1 },
      ]}
    >
      {ribbon ? <Ribbon label={ribbon} ink={ink} /> : null}

      <BrokerLogo
        code={connection.broker}
        name={broker?.name}
        website={broker?.website}
        size={40}
        radius={4}
      />

      <View style={styles.rowText}>
        <AppText style={[styles.rowName, { color: ink.text }]} weight="700" numberOfLines={1}>
          {accountTitle(connection, broker)}
        </AppText>
        <AppText style={[styles.rowBroker, { color: ink.link }]} numberOfLines={1}>
          {accountBroker(connection, broker)}
        </AppText>
        <AppText style={[styles.rowLine, { color: ink.muted }]} numberOfLines={1}>
          {accountLine(connection, broker)}
        </AppText>
        {live ? (
          <>
            <AppText style={[styles.rowBalance, { color: ink.muted }]} numeric numberOfLines={1}>
              {funds ? accountAmount(funds.totalBalance) : EMPTY}
            </AppText>
            <AppText style={[styles.rowLine, { color: ink.muted }]} numberOfLines={1}>
              {pending ? 'Working…' : funds ? `${funds.currency}, last known` : 'Balance loading…'}
            </AppText>
          </>
        ) : (
          <AppText style={[styles.rowStatus, { color: ink.danger }]} numberOfLines={2}>
            {accountStatus(connection)}
          </AppText>
        )}
      </View>

      <Pressable
        onPress={() => onInfo(connection)}
        accessibilityRole="button"
        accessibilityLabel={`Details for ${accountTitle(connection, broker)}`}
        hitSlop={10}
        style={({ pressed }) => [styles.cornerIcon, { opacity: pressed ? 0.5 : 1 }]}
      >
        <InfoIcon color={ink.icon} />
      </Pressable>
    </Pressable>
  );
};

const RADIUS = 26;

const styles = StyleSheet.create({
  retryRow: { alignItems: 'center' },
  content: { paddingHorizontal: 11, paddingTop: 10, paddingBottom: 32, flexGrow: 1 },
  tabs: { paddingHorizontal: 11, paddingTop: 4, paddingBottom: 4 },
  card: { borderRadius: RADIUS, overflow: 'hidden' },
  hero: {
    alignItems: 'center',
    paddingTop: 30,
    paddingBottom: 26,
    paddingHorizontal: 20,
  },
  heroName: { fontSize: TYPE.name, lineHeight: 24, marginTop: 16, textAlign: 'center' },
  heroBroker: { fontSize: TYPE.broker, lineHeight: 22, marginTop: 3, textAlign: 'center' },
  heroLine: { fontSize: TYPE.line, lineHeight: 21, textAlign: 'center' },
  heroLineFirst: { marginTop: 14 },
  heroBalance: { fontSize: TYPE.heroBalance, lineHeight: 32, marginTop: 14, textAlign: 'center' },
  cornerIcon: { position: 'absolute', right: 18, bottom: 18 },
  section: { fontSize: TYPE.section, marginTop: 34, marginBottom: 14, marginLeft: 6 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingTop: 22,
    paddingBottom: 20,
    paddingLeft: 32,
    paddingRight: 56,
    marginBottom: 20,
    gap: 17,
  },
  rowText: { flex: 1 },
  rowName: { fontSize: TYPE.name, lineHeight: 24 },
  rowBroker: { fontSize: TYPE.broker, lineHeight: 22, marginTop: 2 },
  rowLine: { fontSize: TYPE.line, lineHeight: 21, marginTop: 2 },
  rowBalance: { fontSize: TYPE.cardBalance, lineHeight: 30, marginTop: 10 },
  rowStatus: { fontSize: TYPE.line, lineHeight: 21, marginTop: 10 },
  // Centred about (21, 21) and turned 45°, so it crosses the card's left and
  // top edges about 42pt from the corner — MetaTrader's proportions.
  ribbon: {
    position: 'absolute',
    top: 12,
    left: -41,
    width: 124,
    paddingVertical: 2,
    alignItems: 'center',
    transform: [{ rotate: '-45deg' }],
  },
  ribbonText: { fontSize: TYPE.ribbon, color: '#FFFFFF', letterSpacing: 0.3 },
});
