import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { Button, IconButton } from '@/components/common/Button';
import { KeyboardAvoider } from '@/components/common/KeyboardAvoider';
import { BackIcon } from '@/components/common/MenuIcons';
import { TextField } from '@/components/common/Controls';
import { Banner, EmptyState, ErrorView, LoadingView } from '@/components/common/Feedback';
import { Header, Screen } from '@/components/common/Screen';
import { Sheet } from '@/components/common/Sheet';
import { AppText } from '@/components/common/Text';
import { radius, spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import {
  selectBrokerByCode,
  selectBrokerConnecting,
  selectBrokerError,
  selectBrokerLoading,
  useBrokerStore,
} from '@/store/brokerStore';
import type { NormalisedError } from '@/types/api';
import type { CredentialField } from '@/types/broker';
import { isSelectField } from '@/types/broker';

import type { MoreStackParamList } from '@/navigation/types';

/**
 * Link a broker account.
 *
 * ── THE FORM IS THE SERVER'S, NOT THIS FILE'S ─────────────────────────
 * Nothing here knows what a login, a master password or an MT5 server is.
 * The backend answers `credentialFields[]` per broker and this screen
 * renders whatever it is handed, in order, by `type`. That is the whole
 * point: OANDA wants an API token and an account id, IG wants four other
 * things, and a broker registered server-side tomorrow must be
 * connectable by a build shipped today. The moment this file reads
 * `field.key === 'password'` that stops being true.
 *
 * `type: 'select'` is honoured through `isSelectField`, which also
 * requires options to exist — the generic METATRADER broker declares a
 * select with an EMPTY option list, and a picker with nothing in it is an
 * unusable control that blocks the connect outright. It degrades to a
 * text box. Where options do exist they are SUGGESTIONS, not a whitelist,
 * so `allowCustom` keeps a typed-in server name reachable.
 *
 * ── THE PASSWORD (§ secrets) ──────────────────────────────────────────
 * The value in this form is a live trading credential. It exists in this
 * component's state, and nowhere else, for as long as it takes to submit:
 *
 *   · rendered with `secure` (secureTextEntry), so it is never shown;
 *   · never written to the store, to AsyncStorage or to any cache — the
 *     api layer redacts the request body before axios can put it in a log;
 *   · dropped the instant the call returns, on BOTH paths: cleared wholly
 *     on success, and every `type: 'password'` field cleared on failure,
 *     because a rejected connect is most often a wrong password and
 *     leaving it in memory while the trader reads the error is the one
 *     thing this screen must not do.
 *
 * ── A REFUSAL IS A SENTENCE, NOT A CODE ───────────────────────────────
 * The backend can say no in a dozen ways — module disabled, no Broker
 * Terminal entitlement, broker not on the client's allowlist (a 501, of
 * all things), a rate limit shared with verify and disconnect, a broker
 * rejecting the credentials, or a 120-second provisioning call that timed
 * out while SUCCEEDING. `connectGuidance` turns each into the next thing
 * the trader should actually do.
 * ──────────────────────────────────────────────────────────────────────
 */

type Props = NativeStackScreenProps<MoreStackParamList, 'ConnectBroker'>;

const labelFor = (field: CredentialField): string =>
  field.required ? `${field.label} *` : field.label;

/**
 * What to do next, per refusal.
 *
 * Branching on `code`, `status` and `kind` — never on `message`, which
 * `normaliseError` replaces with a neutral fallback whenever the server's
 * own text is too long or too technical to show. The server's sentence is
 * still rendered above this one; this adds the part it cannot know.
 */
const connectGuidance = (error: NormalisedError): string | null => {
  if (error.code === 'UNSUPPORTED_OPERATION') {
    return 'This broker is not enabled for your account. Support can add it to your list.';
  }
  if (error.code === 'BROKER_ACCESS_DENIED' || error.kind === 'forbidden') {
    return 'Your account is not enabled for broker connections. Contact support to request access to the Broker Terminal.';
  }
  if (error.kind === 'not_found') {
    return 'Broker connections are switched off on this server. Ask support to enable the broker module — there is nothing wrong with your account.';
  }
  if (error.status === 429 || error.code === 'RATE_LIMITED' || error.code === 'RATE_LIMIT') {
    return 'Too many attempts. Connecting, verifying and disconnecting share a limit of 20 tries every 15 minutes — wait a few minutes before trying again.';
  }
  if (error.kind === 'timeout') {
    // The single most likely failure of this call, and the most
    // misleading: the server may have finished the job after we gave up.
    return 'The broker did not answer in time. The account may still have been linked — go back, pull to refresh the account list, and only try again if it is not there.';
  }
  if (error.kind === 'network') {
    return 'No connection to the server. Nothing was sent.';
  }
  if (error.status === 504 || error.status === 502) {
    // Same ambiguity as the timeout above, arriving by a different door: a
    // reverse proxy that gives up on the request answers 502/504 itself, so
    // the app never sees ECONNABORTED. Linking an MT account can take a
    // minute and a half, which is longer than a default proxy read timeout —
    // so this is a likely outcome, and treating it as a plain server error
    // would tell the trader to "try again" when a second attempt may create
    // a duplicate.
    return 'The connection took too long to complete. The account may still have been linked — go back, pull to refresh the account list, and only try again if it is not there.';
  }
  if (error.kind === 'unauthorized' || error.code === 'INVALID_TOKEN') {
    return 'The broker rejected these details. Check the account number, use the master (trading) password rather than the investor one, and make sure the server name matches MetaTrader exactly.';
  }
  if (error.kind === 'validation' || error.kind === 'rejected') {
    return 'One of the details above was not accepted. Check each field — the server name in particular has to match MetaTrader character for character.';
  }
  return null;
};

/**
 * The server's own limit: connectBroker declares `label: z.string().trim().max(64)`
 * on a .strict() schema, so one character more rejects the entire connect.
 */
const LABEL_MAX = 64;

export const ConnectBrokerScreen = ({ route, navigation }: Props): React.JSX.Element => {
  const code = route.params.broker;

  const brokerSelector = useMemo(() => selectBrokerByCode(code), [code]);
  const broker = useBrokerStore(brokerSelector);
  const loading = useBrokerStore(selectBrokerLoading);
  const connecting = useBrokerStore(selectBrokerConnecting);
  const error = useBrokerStore(selectBrokerError);
  const connect = useBrokerStore((s) => s.connect);
  const clearError = useBrokerStore((s) => s.clearError);
  const load = useBrokerStore((s) => s.load);

  /**
   * The only place a credential lives. A plain `Record<string, string>`
   * keyed by whatever the server declared — no per-broker shape, and no
   * field name written down in this file.
   */
  const [values, setValues] = useState<Record<string, string>>({});
  /**
   * Seeded from the existing connection when this is a RECONNECT.
   *
   * Connecting again is how a trader fixes a connection gone INVALID, and it
   * re-POSTs the whole record — so an empty box here does not mean "leave the
   * name alone", it means "set the name to nothing". Someone re-entering a
   * password would silently lose "My Exness live".
   */
  const existingLabel = useBrokerStore(
    (s) => s.connections.find((c) => c.broker === code)?.label ?? '',
  );
  const [label, setLabel] = useState(existingLabel);
  /** Required-field errors appear after the first submit, not while typing. */
  const [attempted, setAttempted] = useState(false);

  const fields = useMemo((): CredentialField[] => broker?.credentialFields ?? [], [broker]);

  // A refusal from an earlier screen is not this form's error, and this
  // form's error must not follow the trader back to the account list.
  useEffect(() => {
    clearError();
    return clearError;
  }, [clearError]);

  // Cold start or deep link: the catalogue is what carries the form.
  useEffect(() => {
    if (!broker) void load();
  }, [broker, load]);

  const setField = useCallback((key: string, value: string) => {
    setValues((previous) => ({ ...previous, [key]: value }));
  }, []);

  const missing = useMemo(
    () => fields.filter((field) => field.required && (values[field.key] ?? '').trim().length === 0),
    [fields, values],
  );

  const canSubmit = fields.length > 0 && missing.length === 0 && !connecting;

  const handleSubmit = useCallback(async (): Promise<void> => {
    setAttempted(true);
    if (!canSubmit) return;
    clearError();

    // The connect schema is .strict() with label max(64): an over-long name
    // fails the WHOLE request, and the rejection reads as if a credential was
    // wrong. Capped here so the account still links, with the name shortened.
    const trimmedLabel = label.trim().slice(0, LABEL_MAX);
    try {
      await connect({
        broker: code,
        credentials: values,
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
      });
      // The credential stops existing here, before anything else happens.
      setValues({});
      navigation.goBack();
    } catch {
      // The store holds the NormalisedError (`connect` rethrows precisely
      // so this form can stay open with the login still typed in). Every
      // secret is dropped; everything else is kept, because retyping an
      // account number and a server name to fix a password is punishment.
      setValues((previous) => {
        const next = { ...previous };
        for (const field of fields) {
          if (field.type === 'password') next[field.key] = '';
        }
        return next;
      });
    }
  }, [canSubmit, clearError, connect, code, values, label, fields, navigation]);

  const header = (
    <Header
      title={broker?.name ?? code}
      subtitle={broker ? `Connect ${broker.code}` : 'Connect account'}
      left={
        <IconButton onPress={navigation.goBack} accessibilityLabel="Back" disabled={connecting}>
          <BackIcon />
        </IconButton>
      }
    />
  );

  if (!broker) {
    return (
      <Screen sunken edges={['top']}>
        {header}
        {loading ? (
          <LoadingView label="Loading broker" />
        ) : error ? (
          // The catalogue fetch FAILED. Blaming the trader's entitlement here
          // was wrong in the common case: a dropped connection, a timeout or a
          // 5xx all land in this branch, and none of them are "ask support to
          // enable it". Retry is always offered, because ErrorView only shows
          // its own button for errors it considers retryable.
          <>
            <ErrorView error={error} onRetry={() => void load()} />
            <View style={styles.retryRow}>
              <Button label="Try again" onPress={() => void load()} variant="secondary" size="sm" />
            </View>
          </>
        ) : (
          <EmptyState
            title="Broker unavailable"
            message={`${code} is not in the list of brokers enabled for your account. Ask support to enable it, then try again.`}
            actionLabel="Back"
            onAction={navigation.goBack}
          />
        )}
      </Screen>
    );
  }

  const guidance = error ? connectGuidance(error) : null;

  return (
    <Screen sunken edges={['top']}>
      {header}

      <KeyboardAvoider style={styles.flex}>
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {broker.description ? (
            <AppText variant="caption" tone="tertiary">
              {broker.description}
            </AppText>
          ) : null}

          {/* An empty credentialFields array means the server could not
              build the form — a misconfiguration, NOT a broker that needs
              no credentials. Connecting anyway posts an empty map and
              earns an opaque rejection, so the form says so instead. */}
          {fields.length === 0 ? (
            <Banner
              tone="warning"
              message={`${broker.name} did not return a sign-in form, so there is nothing to fill in. This is a server-side configuration problem — please report it to support.`}
            />
          ) : null}

          {error ? <Banner message={error.message} tone="danger" /> : null}
          {guidance ? (
            <AppText variant="caption" tone="warning">
              {guidance}
            </AppText>
          ) : null}

          {connecting ? (
            <Banner
              tone="info"
              message="Signing in at the broker. This can take up to a minute — the account is being provisioned and logged in. Keep this screen open."
            />
          ) : null}

          <View style={styles.form}>
            {fields.map((field) => {
              const value = values[field.key] ?? '';
              const fieldError =
                attempted && field.required && value.trim().length === 0
                  ? `${field.label} is required`
                  : null;

              return isSelectField(field) ? (
                <SelectCredentialField
                  key={field.key}
                  field={field}
                  value={value}
                  onChange={(next) => setField(field.key, next)}
                  error={fieldError}
                />
              ) : (
                <TextCredentialField
                  key={field.key}
                  field={field}
                  value={value}
                  onChange={(next) => setField(field.key, next)}
                  error={fieldError}
                />
              );
            })}

            {/* Not a credential — a top-level `label` on the request, and
                the name this account is shown under on the list. */}
            {fields.length > 0 ? (
              <TextField
                label="Account name (optional)"
                value={label}
                onChange={(next) => setLabel(next.slice(0, LABEL_MAX))}
                placeholder={`e.g. My ${broker.name} account`}
                autoCapitalize="words"
              />
            ) : null}

            <Button
              label="Connect"
              onPress={() => void handleSubmit()}
              // Pressable while a required field is empty, ON PURPOSE. It was
              // disabled={!canSubmit}, and canSubmit already required every
              // field to be filled — so setAttempted(true) inside handleSubmit
              // was unreachable and the per-field "is required" message could
              // never appear. A disabled button tells a trader nothing about
              // WHICH field is missing; submitting still sends nothing, because
              // handleSubmit returns early on the same check.
              disabled={connecting || fields.length === 0}
              loading={connecting}
              fullWidth
              size="lg"
            />
          </View>

          <AppText variant="micro" tone="tertiary" style={styles.note}>
            Your password is sent once, over an encrypted connection, to link this account. It is
            never saved on this device, never cached and never written to a log.
          </AppText>

          {broker.website ? (
            <AppText variant="micro" tone="tertiary" style={styles.note}>
              {broker.website}
            </AppText>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>
    </Screen>
  );
};

// ── Fields ───────────────────────────────────────────────────────────

interface FieldProps {
  field: CredentialField;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}

/**
 * Text and password inputs.
 *
 * `secure` comes from the DECLARED type, not from the field's name, which
 * is what keeps a future broker's secret masked without a code change.
 */
const TextCredentialField = ({ field, value, onChange, error }: FieldProps): React.JSX.Element => (
  <View style={styles.fieldBlock}>
    <TextField
      label={labelFor(field)}
      value={value}
      onChange={onChange}
      placeholder={field.placeholder ?? undefined}
      secure={field.type === 'password'}
      error={error}
    />
    {field.help && !error ? (
      <AppText variant="micro" tone="tertiary">
        {field.help}
      </AppText>
    ) : null}
  </View>
);

/**
 * A picker that can always be escaped.
 *
 * The options are the catalogue's SUGGESTIONS — a trader whose MT server
 * is not among the dozen we happen to know must still be able to type it,
 * so `allowCustom` swaps the picker for a text box. The custom marker is a
 * UI state, never a value: choosing "Other" empties the field, so no
 * sentinel string can ever be posted as the trader's server name.
 */
const SelectCredentialField = ({ field, value, onChange, error }: FieldProps): React.JSX.Element => {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);

  // A value the catalogue has never heard of can only have been typed, so
  // the field reopens in custom mode rather than showing "Select…" over a
  // value that is really there.
  const showCustom = custom || (value.length > 0 && !field.options.includes(value));

  const choose = useCallback(
    (option: string) => {
      setCustom(false);
      onChange(option);
      setOpen(false);
    },
    [onChange],
  );

  const chooseCustom = useCallback(() => {
    setCustom(true);
    onChange('');
    setOpen(false);
  }, [onChange]);

  const backToList = useCallback(() => {
    setCustom(false);
    onChange('');
  }, [onChange]);

  if (showCustom) {
    return (
      <View style={styles.fieldBlock}>
        <TextField
          label={labelFor(field)}
          value={value}
          onChange={onChange}
          placeholder={field.placeholder ?? `Type ${field.label}`}
          error={error}
          autoFocus={custom}
        />
        {field.help && !error ? (
          <AppText variant="micro" tone="tertiary">
            {field.help}
          </AppText>
        ) : null}
        <Pressable onPress={backToList} hitSlop={6}>
          <AppText variant="micro" tone="accent" weight="600">
            Choose from the list instead
          </AppText>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fieldBlock}>
      <AppText variant="micro" tone="tertiary" uppercase>
        {labelFor(field)}
      </AppText>

      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Choose ${field.label}`}
        style={[
          styles.select,
          { borderColor: error ? colors.down : colors.border, backgroundColor: colors.surface },
        ]}
      >
        <AppText
          variant="body"
          tone={value ? 'default' : 'tertiary'}
          numberOfLines={1}
          style={styles.flexText}
        >
          {value || field.placeholder || `Select ${field.label}`}
        </AppText>
        <AppText variant="caption" tone="tertiary">
          ▾
        </AppText>
      </Pressable>

      {error ? (
        <AppText variant="micro" tone="down">
          {error}
        </AppText>
      ) : field.help ? (
        <AppText variant="micro" tone="tertiary">
          {field.help}
        </AppText>
      ) : null}

      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        title={field.label}
        subtitle={field.help ?? undefined}
      >
        {field.options.map((option) => {
          const active = option === value;
          return (
            <Pressable
              key={option}
              onPress={() => choose(option)}
              style={[
                styles.optionRow,
                {
                  borderColor: active ? colors.accent : colors.border,
                  backgroundColor: active ? colors.accentSoft : 'transparent',
                },
              ]}
            >
              <AppText
                variant="label"
                weight={active ? '600' : '500'}
                numberOfLines={1}
                style={styles.flexText}
              >
                {option}
              </AppText>
              {active ? (
                <AppText variant="label" tone="accent" weight="700">
                  ✓
                </AppText>
              ) : null}
            </Pressable>
          );
        })}

        {field.allowCustom ? (
          <Pressable
            onPress={chooseCustom}
            style={[styles.optionRow, { borderColor: colors.border }]}
          >
            <AppText variant="label" tone="accent" weight="600">
              Other — type it manually…
            </AppText>
          </Pressable>
        ) : null}
      </Sheet>
    </View>
  );
};

const styles = StyleSheet.create({
  retryRow: {
    alignItems: 'center',
  },
  flex: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  form: { gap: spacing.lg },
  fieldBlock: { gap: spacing.xs },
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    height: 40,
    gap: spacing.md,
  },
  flexText: { flexShrink: 1 },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.lg,
    gap: spacing.lg,
  },
  note: { textAlign: 'center', paddingHorizontal: spacing.md },
});
