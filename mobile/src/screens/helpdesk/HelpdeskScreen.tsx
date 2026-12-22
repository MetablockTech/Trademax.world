import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { adaptTicket, helpdeskApi } from '@/api/account.extra.api';
import { Segmented } from '@/components/common/Controls';
import { DrawerButton } from '@/components/common/DrawerButton';
import { Header, Screen } from '@/components/common/Screen';
import { HelpdeskChatView } from '@/components/helpdesk/HelpdeskChatView';
import { KnowledgeBaseView } from '@/components/helpdesk/KnowledgeBaseView';
import { NewTicketView } from '@/components/helpdesk/NewTicketView';
import { TicketsView } from '@/components/helpdesk/TicketsView';
import { spacing } from '@/constants/theme';
import { openWebDestination } from '@/navigation/openWebDestination';
import type { MoreStackParamList } from '@/navigation/types';
import type { KbArticle, SupportTicket } from '@/types/account';
import type { NormalisedError } from '@/types/api';
import { useSiteContentStore } from '@/store/siteContentStore';
import { isNormalisedError, normaliseError } from '@/utils/errors';
import { isHelpdeskTicket, mergeTicket, type KbDestination } from '@/utils/helpdesk';
import { wsManager } from '@/websocket/WebSocketManager';

type Props = NativeStackScreenProps<MoreStackParamList, 'Helpdesk'>;

type HelpdeskTab = 'chat' | 'faq' | 'tickets' | 'new';

/**
 * Helpdesk: Live Chat, the Knowledge Base, My Tickets and New Ticket,
 * opening on the Knowledge Base.
 *
 * The screen owns the articles and the tickets, so each tab's count is right
 * before the tab is opened, and a ticket filed under New is already in My
 * Tickets when the screen switches there.
 *
 * ── ON PURPOSE ────────────────────────────────────────────────────────
 * - My Tickets keeps every ticket filed from the Helpdesk, whatever its
 *   category — listing SUPPORT only would hide a Bug report from the list
 *   it was filed into.
 * - The knowledge base is the admin's list as it is (Admin → Knowledge
 *   Base); the app keeps no answers of its own.
 * - Attachments are images only until a build ships a document picker.
 * ──────────────────────────────────────────────────────────────────────
 */
export const HelpdeskScreen = ({ navigation }: Props): React.JSX.Element => {
  // Admin → Service Times — the same figure the New ticket note gives.
  const reply = useSiteContentStore((s) => s.serviceTimes.supportReply);
  const [tab, setTab] = useState<HelpdeskTab>('faq');

  const [articles, setArticles] = useState<KbArticle[]>([]);
  const [kbLoading, setKbLoading] = useState(true);
  const [kbError, setKbError] = useState<NormalisedError | null>(null);

  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(true);
  const [ticketsError, setTicketsError] = useState<NormalisedError | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [chatUnread, setChatUnread] = useState(0);
  const tabRef = useRef<HelpdeskTab>(tab);
  useEffect(() => {
    tabRef.current = tab;
    if (tab === 'chat') setChatUnread(0);
  }, [tab]);

  const loadKb = useCallback(async () => {
    setKbLoading(true);
    try {
      setArticles(await helpdeskApi.knowledgeBase());
      setKbError(null);
    } catch (e) {
      setKbError(isNormalisedError(e) ? e : normaliseError(e, 'helpdesk.knowledgeBase'));
    } finally {
      setKbLoading(false);
    }
  }, []);

  // A failed refresh keeps the list on screen and says so only when there is
  // nothing to show — the preservation rule.
  const loadTickets = useCallback(async () => {
    try {
      const rows = await helpdeskApi.tickets();
      setTickets(rows.filter(isHelpdeskTicket));
      setTicketsError(null);
    } catch (e) {
      setTicketsError(isNormalisedError(e) ? e : normaliseError(e, 'helpdesk.tickets'));
    } finally {
      setTicketsLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadKb();
    void loadTickets();
  }, [loadKb, loadTickets]);

  // An admin reply or status change, pushed — merged into My Tickets in place.
  useEffect(
    () =>
      wsManager.subscribe('user:tickets', (data) => {
        const raw = (data as { ticket?: Record<string, unknown> } | null)?.ticket;
        if (!raw || typeof raw !== 'object') return;
        const ticket = adaptTicket(raw);
        if (ticket.id) setTickets((prev) => mergeTicket(prev, ticket));
      }),
    [],
  );

  // Support wrote while the trader is elsewhere on the Helpdesk → the Chat tab says so.
  useEffect(
    () =>
      wsManager.subscribe('user:chat', (data) => {
        const d = data as { event?: string; message?: { senderRole?: string } } | null;
        if (d?.event === 'message' && d.message?.senderRole !== 'USER' && tabRef.current !== 'chat') {
          setChatUnread((n) => n + 1);
        }
      }),
    [],
  );

  const onNavigate = useCallback(
    (to: KbDestination) => openWebDestination(navigation, to),
    [navigation],
  );

  const tabs: readonly { value: HelpdeskTab; label: string }[] = [
    { value: 'chat', label: chatUnread ? `Chat (${chatUnread})` : 'Chat' },
    { value: 'faq', label: articles.length ? `Help (${articles.length})` : 'Help' },
    { value: 'tickets', label: tickets.length ? `Tickets (${tickets.length})` : 'Tickets' },
    { value: 'new', label: 'New' },
  ];

  return (
    <Screen sunken edges={['top']}>
      <Header
        title="Helpdesk"
        subtitle={`Browse the knowledge base, or open a ticket — we usually respond within ${reply}`}
        left={<DrawerButton />}
      />
      <View style={styles.tabs}>
        <Segmented options={tabs} value={tab} onChange={setTab} />
      </View>

      {tab === 'chat' ? (
        <HelpdeskChatView />
      ) : tab === 'faq' ? (
        <KnowledgeBaseView
          articles={articles}
          loading={kbLoading}
          error={kbError}
          onRetry={() => void loadKb()}
          onOpenTicket={() => setTab('new')}
          onNavigate={onNavigate}
        />
      ) : tab === 'tickets' ? (
        <TicketsView
          tickets={tickets}
          loading={ticketsLoading}
          error={ticketsError}
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void loadTickets();
          }}
          onNew={() => setTab('new')}
        />
      ) : (
        <NewTicketView
          onSubmitted={() => {
            setTab('tickets');
            void loadTickets();
          }}
          onCancel={() => setTab('faq')}
        />
      )}
    </Screen>
  );
};

const styles = StyleSheet.create({
  tabs: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
});
