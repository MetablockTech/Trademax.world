import React from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';

import { Button } from '@/components/common/Button';
import { EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { SupportTicket } from '@/types/account';
import type { NormalisedError } from '@/types/api';
import { formatDate } from '@/utils/format';
import { ticketRef, ticketStatusLabel, ticketTone } from '@/utils/helpdesk';

/**
 * My Tickets — Helpdesk.jsx's tickets pane: subject, reference and date,
 * the first lines of what was written, its status, and support's reply when
 * there is one. Admin replies and status changes arrive live (`user:tickets`,
 * merged by the screen).
 */
export const TicketsView = ({
  tickets,
  loading,
  error,
  refreshing,
  onRefresh,
  onNew,
}: {
  tickets: readonly SupportTicket[];
  loading: boolean;
  error: NormalisedError | null;
  refreshing: boolean;
  onRefresh: () => void;
  onNew: () => void;
}): React.JSX.Element => {
  const { colors } = useTheme();

  if (loading && tickets.length === 0) return <LoadingView label="Loading your tickets" />;
  if (error && tickets.length === 0) return <ErrorView error={error} onRetry={onRefresh} />;

  return (
    <FlatList
      data={tickets}
      keyExtractor={(t) => t.id}
      contentContainerStyle={tickets.length === 0 ? styles.emptyList : styles.list}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
      ListHeaderComponent={
        tickets.length > 0 ? (
          <View style={styles.head}>
            <AppText variant="label" weight="700">
              Your tickets
            </AppText>
            <Button label="+ New ticket" onPress={onNew} size="sm" />
          </View>
        ) : null
      }
      renderItem={({ item }) => <TicketRow ticket={item} />}
      ListEmptyComponent={
        <View style={styles.empty}>
          <EmptyState
            title="No tickets yet"
            message="Browse the help articles — most issues are answered there."
          />
          <Button label="Open your first ticket" onPress={onNew} size="sm" />
        </View>
      }
    />
  );
};

const TicketRow = ({ ticket }: { ticket: SupportTicket }): React.JSX.Element => {
  const { colors } = useTheme();
  const tone = ticketTone(ticket.status);
  const hex = tone === 'up' ? colors.up : tone === 'down' ? colors.down : tone === 'warning' ? colors.warning : colors.accent;
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View style={styles.row}>
        <View style={styles.flex}>
          <AppText variant="label" weight="700">
            {ticket.subject}
          </AppText>
          <AppText variant="micro" tone="tertiary" numeric>
            {`${ticketRef(ticket.id)} · ${ticket.createdAt ? formatDate(ticket.createdAt) : '—'}`}
          </AppText>
        </View>
        <View style={[styles.status, { borderColor: hex }]}>
          <AppText variant="micro" weight="700" style={{ color: hex }}>
            {ticketStatusLabel(ticket.status)}
          </AppText>
        </View>
      </View>
      <AppText variant="caption" tone="secondary" numberOfLines={2}>
        {ticket.message}
      </AppText>
      {ticket.attachmentName ? (
        <AppText variant="micro" tone="tertiary">
          {`📎 ${ticket.attachmentName}`}
        </AppText>
      ) : null}
      {ticket.adminReply ? (
        <View style={[styles.reply, { borderLeftColor: colors.accent, backgroundColor: colors.accentSoft }]}>
          <AppText variant="micro" tone="accent" weight="700">
            {`SUPPORT REPLY${ticket.repliedAt ? ` · ${formatDate(ticket.repliedAt)}` : ''}`}
          </AppText>
          <AppText variant="caption">{ticket.adminReply}</AppText>
        </View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  list: { padding: spacing.md, gap: spacing.sm },
  emptyList: { flexGrow: 1, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs },
  empty: { alignItems: 'center', gap: spacing.md },
  card: { borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, padding: spacing.lg, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  status: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  reply: { borderLeftWidth: 2, paddingLeft: spacing.md, paddingVertical: spacing.sm, gap: 2, borderRadius: 4 },
});
