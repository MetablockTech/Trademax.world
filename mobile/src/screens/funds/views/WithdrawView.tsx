import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/common/Button';
import { useSiteContentStore } from '@/store/siteContentStore';
import { AppText } from '@/components/common/Text';
import { ArrowGlyph, InfoGlyph, ShieldGlyph, SwapGlyph, WithdrawGlyph } from '@/components/funds/FundsIcons';
import {
  AmountField,
  CardHeader,
  ChoiceCard,
  FCard,
  FInput,
  Initials,
  KV,
  Notice,
  PresetRow,
  SelectField,
  StatusBadge,
  StepBar,
  StepTitle,
  SummaryCell,
  TINT,
  Tag,
  WizardFooter,
  WizardHeader,
} from '@/components/funds/FundsUI';
import { WithdrawalMethodPicker } from '@/components/funds/WithdrawalMethods';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useAccountStore } from '@/store/accountStore';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import type { NormalisedError } from '@/types/api';
import { toNumber } from '@/utils/decimal';
import { currencySymbol } from '@/utils/format';
import {
  WITHDRAW_CURRENCIES,
  WITHDRAW_METHODS,
  accountFreeIn,
  accountName,
  convertAmount,
  fmtDay,
  isDomesticRail,
  isPractice,
  moneyIn,
  openPayoutTypes,
  otherWallets,
  rateOr,
  shareOf,
  verifiedMethods,
  withdrawSteps,
  type PayoutType,
} from '@/utils/funds';

import type { FundsNav } from './nav';

/**
 * Withdraw Funds — the web's WithdrawView: Account → Method → Amount →
 * Destination → Confirmation, with the "Also held in" converter on the
 * amount step and the Recent Withdrawals table under the flow.
 *
 * The destination is a saved, VERIFIED method named by id — never typed here.
 * A destination typed at withdrawal time is chosen by whoever is holding the
 * phone, which is exactly what verification exists to stop mattering.
 */
export const WithdrawView = memo(function WithdrawView({ nav, onDone }: { nav: FundsNav; onDone: () => void }) {
  const { colors } = useTheme();
  // Admin → Service Times.
  const processing = useSiteContentStore((s) => s.serviceTimes.withdrawalProcessing);
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const balances = useWalletStore(useShallow((s) => s.balances));
  const methods = useWalletStore(useShallow((s) => s.methods));
  const rails = useWalletStore(useShallow((s) => s.rails));
  const withdrawals = useWalletStore(useShallow((s) => s.withdrawals));
  const fxRate = useWalletStore((s) => s.fxRate);
  const submitWithdrawal = useWalletStore((s) => s.submitWithdrawal);
  const convert = useWalletStore((s) => s.convert);
  const show = useToastStore((s) => s.show);

  const [accountId, setAccountId] = useState(
    () => accounts.find((a) => !isPractice(a.accountType))?.id ?? accounts[0]?.id ?? '',
  );
  const [currency, setCurrency] = useState<string>('INR');
  const [method, setMethod] = useState<PayoutType>('UPI');
  const [amount, setAmount] = useState('');
  const [withdrawalMethodId, setWithdrawalMethodId] = useState('');
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<NormalisedError | null>(null);

  const [converterOpen, setConverterOpen] = useState(false);
  const [convertFrom, setConvertFrom] = useState('USD');
  const [convertAmt, setConvertAmt] = useState('');
  const [converting, setConverting] = useState(false);

  useEffect(() => {
    if (accountId && accounts.some((a) => a.id === accountId)) return;
    setAccountId(accounts.find((a) => !isPractice(a.accountType))?.id ?? accounts[0]?.id ?? '');
  }, [accountId, accounts]);

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const practice = account ? isPractice(account.accountType) : false;
  const rate = rateOr(fxRate);

  /** A rail is offered when it is paying out, and — for UPI and bank — only in rupees. */
  const openTypes = useMemo(() => openPayoutTypes(rails), [rails]);
  const allowed = useCallback(
    (id: PayoutType) => openTypes.includes(id) && (!isDomesticRail(id) || currency === 'INR'),
    [currency, openTypes],
  );

  // UPI and bank are domestic rails: withdrawing in anything but rupees moves
  // to crypto, as the web does. A rail the admin closed moves the same way.
  useEffect(() => {
    if (allowed(method)) return;
    const next = WITHDRAW_METHODS.find((m) => allowed(m.id));
    if (next) setMethod(next.id);
  }, [allowed, method]);

  const steps = withdrawSteps(practice);
  const index = Math.min(step, steps.length - 1);
  const stepId = steps[index]?.id;
  const methodMeta = WITHDRAW_METHODS.find((m) => m.id === method) ?? WITHDRAW_METHODS[0];

  const available = account ? accountFreeIn(balances, account.id, currency, rate) : 0;
  const others = account ? otherWallets(balances, account.id, currency) : [];
  const n = Number(amount) || 0;
  const over = n > available;
  const symbol = currencySymbol(currency) || `${currency} `;

  const chosen = useMemo(
    () => verifiedMethods(methods).find((m) => m.id === withdrawalMethodId) ?? null,
    [methods, withdrawalMethodId],
  );

  const canNext = ((): boolean => {
    if (stepId === 'account') return !!accountId;
    if (stepId === 'method') return !!method && allowed(method);
    if (stepId === 'amount') return !!amount && n >= (practice ? 1 : methodMeta?.min ?? 1) && !over;
    if (stepId === 'destination') return !!chosen;
    return true;
  })();

  const submit = useCallback(async () => {
    if (!account) return;
    if (!amount || n <= 0) {
      setError({ kind: 'validation', message: 'Enter a valid amount', retryable: false });
      return;
    }
    if (n > available) {
      setError({ kind: 'validation', message: `Insufficient balance. Available: ${moneyIn(available, currency)}`, retryable: false });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Practice money pays out nowhere, and the web skips the destination
      // for it. The server's verified-method gate still runs BEFORE its demo
      // branch, so a verified method is named when there is one; nothing is
      // sent anywhere either way.
      const practiceMethod = practice ? verifiedMethods(methods)[0]?.id ?? '' : '';
      await submitWithdrawal({
        accountId: account.id,
        currency,
        amount,
        method: practice ? 'DEMO' : (chosen?.type ?? method),
        withdrawalMethodId: practice ? practiceMethod : (chosen?.id ?? ''),
      });
      show({
        tone: 'accent',
        title: practice ? 'Demo withdrawal completed instantly' : `Withdrawal request submitted — admin will process within ${processing}`,
      });
      onDone();
    } catch (e) {
      setError(e as NormalisedError);
    } finally {
      setBusy(false);
    }
  }, [account, amount, available, chosen, currency, method, methods, n, onDone, practice, show, submitWithdrawal]);

  const srcWallet = others.find((w) => w.currency === convertFrom) ?? null;
  const convertN = Math.max(0, Number(convertAmt) || 0);
  const convertOver = convertN > toNumber(srcWallet?.free);
  const converted = convertAmount(convertN, convertFrom, currency, rate);

  const submitConvert = useCallback(async () => {
    if (!account || !convertN || convertOver) return;
    setConverting(true);
    try {
      await convert({ accountId: account.id, fromCurrency: convertFrom, toCurrency: currency, amount: String(convertN) });
      show({ tone: 'accent', title: `Converted ${moneyIn(convertN, convertFrom)} to ${moneyIn(converted, currency)}` });
      setConverterOpen(false);
      setConvertAmt('');
    } catch (e) {
      show({ tone: 'down', title: 'Not converted', message: (e as { message?: string }).message ?? 'Currency conversion is not available — please contact support.' });
    } finally {
      setConverting(false);
    }
  }, [account, convert, convertFrom, convertN, convertOver, converted, currency, show]);

  const alt = currency === 'INR' ? 'USD' : 'INR';
  const altAmount = convertAmount(n, currency === 'INR' ? 'INR' : 'USD', alt, rate);

  return (
    <View style={styles.stack}>
      <FCard>
        <WizardHeader
          icon={<WithdrawGlyph color={TINT.indigo} size={20} />}
          tint={TINT.indigo}
          title="Withdraw Funds"
          subtitle="Request a withdrawal to your registered bank or wallet"
          onSupport={nav.openHelpdesk}
          onClose={() => nav.go('overview')}
        />
        <StepBar steps={steps} index={index} />

        {error ? (
          <Notice tone="danger">
            <View style={styles.errorBody}>
              <AppText variant="caption" tone="down" weight="600">
                {error.message}
              </AppText>
              {error.code === 'WITHDRAWAL_METHOD_REQUIRED' ? (
                <Button label="Add Withdrawal Method" size="sm" onPress={() => nav.go('withdrawal-methods')} style={styles.selfStart} />
              ) : null}
            </View>
          </Notice>
        ) : null}

        {stepId === 'account' ? (
          <View style={styles.stack}>
            <StepTitle title="Withdraw from" sub="Pick an account to withdraw funds from." />
            {accounts.map((a) => {
              const liveAcc = !isPractice(a.accountType);
              return (
                <ChoiceCard
                  key={a.id}
                  selected={a.id === accountId}
                  onPress={() => setAccountId(a.id)}
                  icon={<Initials text={accountName(a)} />}
                  title={accountName(a)}
                  badge={<Tag label={liveAcc ? 'Live · Real' : 'Demo'} tone={liveAcc ? 'accent' : 'secondary'} />}
                  sub={a.accountNumber}
                  meta={`Available ${moneyIn(accountFreeIn(balances, a.id, currency, rate), currency)} · ${currency}`}
                />
              );
            })}
            {practice ? (
              <Notice tone="info">Demo withdrawals are processed instantly — no payment details or admin review needed.</Notice>
            ) : null}
          </View>
        ) : null}

        {stepId === 'method' ? (
          <View style={styles.stack}>
            <StepTitle title="Choose withdrawal method" sub="Where should we send the funds?" />
            {WITHDRAW_METHODS.map((m) => {
              const paused = !openTypes.includes(m.id);
              const inrOnly = isDomesticRail(m.id) && currency !== 'INR';
              return (
                <ChoiceCard
                  key={m.id}
                  selected={m.id === method}
                  disabled={paused || inrOnly}
                  onPress={() => setMethod(m.id)}
                  title={m.label}
                  sub={paused ? 'Payouts on this rail are paused right now.' : inrOnly ? `${m.label} settles in INR only.` : m.sub}
                  meta={`Min · ${symbol}${m.min}`}
                />
              );
            })}
          </View>
        ) : null}

        {stepId === 'amount' ? (
          <View style={styles.stack}>
            <StepTitle title="How much would you like to withdraw?" sub="Pick a preset or enter your own." />
            <View style={[styles.hero, { backgroundColor: colors.upSoft, borderColor: colors.up }]}>
              <View style={styles.heroTop}>
                <View style={styles.flex}>
                  <AppText variant="micro" tone="tertiary" weight="700" uppercase>
                    Available to Withdraw
                  </AppText>
                  <AppText variant="title" tone="up" weight="700" numeric>
                    {moneyIn(available, currency)}
                  </AppText>
                </View>
                <Button label="Use MAX" size="sm" variant="secondary" onPress={() => setAmount(shareOf(available, 100))} disabled={available <= 0} />
              </View>
              {others.length > 0 ? (
                <View style={[styles.also, { borderTopColor: colors.border }]}>
                  <InfoGlyph color={colors.accent} size={13} />
                  <AppText variant="caption" tone="secondary">
                    Also held in:
                  </AppText>
                  {others.map((w) => (
                    <Pressable key={w.currency} onPress={() => setCurrency(w.currency)} style={[styles.chip, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                      <AppText variant="caption" weight="700" numeric>
                        {moneyIn(w.free, w.currency)}
                      </AppText>
                    </Pressable>
                  ))}
                  <Pressable
                    onPress={() => {
                      const first = others[0];
                      if (first) {
                        setConvertFrom(first.currency);
                        setConvertAmt(String(toNumber(first.free)));
                      }
                      setConverterOpen((v) => !v);
                    }}
                    style={[styles.chip, { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}
                  >
                    <View style={styles.inline}>
                      <SwapGlyph color={colors.accent} size={12} />
                      <AppText variant="caption" tone="accent" weight="700">
                        Convert to {currency}
                      </AppText>
                    </View>
                  </Pressable>
                </View>
              ) : null}
              {converterOpen && others.length > 0 ? (
                <View style={[styles.converter, { borderColor: colors.accent, backgroundColor: colors.surface }]}>
                  <AppText variant="label" weight="700">
                    Convert to {currency}
                  </AppText>
                  <SelectField
                    label="From"
                    value={convertFrom}
                    options={others.map((w) => ({ value: w.currency, label: `${w.currency} (Free: ${moneyIn(w.free, w.currency)})` }))}
                    onChange={setConvertFrom}
                  />
                  <FInput
                    label="Amount"
                    value={convertAmt}
                    onChange={(v) => setConvertAmt(v.replace(/,/g, '.').replace(/[^\d.]/g, ''))}
                    keyboardType="decimal-pad"
                    mono
                    error={convertOver ? 'Exceeds available balance' : null}
                  />
                  <View style={[styles.give, { backgroundColor: colors.surfaceAlt }]}>
                    <AppText variant="caption" tone="tertiary">
                      You give <AppText variant="caption" weight="700" numeric>{moneyIn(convertN, convertFrom)}</AppText>
                    </AppText>
                    <ArrowGlyph color={colors.textTertiary} size={12} />
                    <AppText variant="caption" tone="tertiary">
                      You get <AppText variant="caption" tone="up" weight="700" numeric>{moneyIn(converted, currency)}</AppText>
                    </AppText>
                  </View>
                  <AppText variant="micro" tone="tertiary" numeric>
                    Rate · 1 USD = {moneyIn(rate, 'INR')} (live)
                  </AppText>
                  <View style={styles.row2}>
                    <Button label="Cancel" variant="secondary" size="sm" onPress={() => setConverterOpen(false)} style={styles.flex} />
                    <Button
                      label={converting ? 'Converting…' : 'Confirm Conversion'}
                      size="sm"
                      onPress={() => void submitConvert()}
                      disabled={!convertN || convertOver}
                      loading={converting}
                      style={styles.flex}
                    />
                  </View>
                </View>
              ) : null}
            </View>

            <PresetRow
              options={[25, 50, 75, 100].map((pct) => {
                const v = shareOf(available, pct);
                return { key: String(pct), label: pct === 100 ? 'MAX' : `${pct}%`, selected: !!amount && Math.abs(n - Number(v)) < 0.01 };
              })}
              onPick={(k) => setAmount(shareOf(available, Number(k)))}
            />
            <AmountField
              label="Custom amount"
              value={amount}
              onChange={setAmount}
              currency={currency}
              currencies={WITHDRAW_CURRENCIES}
              onCurrency={setCurrency}
              error={over ? 'Exceeds your available balance' : null}
              hint={!practice && methodMeta ? `Minimum ${symbol}${methodMeta.min} by ${methodMeta.label}` : undefined}
            />
            <View style={[styles.summary, { backgroundColor: colors.surfaceAlt }]}>
              <SummaryCell label="You Withdraw" value={moneyIn(n, currency)} sub={`≈ ${moneyIn(altAmount, alt)}`} />
              <SummaryCell label="Fees" value={moneyIn(0, currency)} sub={`≈ ${moneyIn(0, alt)}`} tone="up" />
              <SummaryCell label="You Receive" value={moneyIn(n, currency)} sub={`≈ ${moneyIn(altAmount, alt)}`} />
            </View>
            <View style={[styles.fx, { backgroundColor: colors.accentSoft }]}>
              <AppText variant="caption" tone="secondary">
                ● Live FX rate
              </AppText>
              <AppText variant="caption" weight="700" numeric>
                1 USD = {moneyIn(rate, 'INR')}
              </AppText>
            </View>
          </View>
        ) : null}

        {stepId === 'destination' ? (
          <View style={styles.stack}>
            <StepTitle title="Destination" sub="Funds can only be sent to a destination you have already registered and had verified." />
            <WithdrawalMethodPicker
              value={withdrawalMethodId}
              onChange={setWithdrawalMethodId}
              onManage={() => nav.go('withdrawal-methods')}
              allowTypes={[method]}
              emptyNote={`No verified ${methodMeta?.label ?? method} destination yet. Add one under Withdrawal Methods, or go back and choose another method.`}
            />
          </View>
        ) : null}

        {stepId === 'confirm' && account ? (
          <View style={styles.stack}>
            <StepTitle title="Review & confirm" sub="Double-check the details before submitting." />
            <View style={[styles.review, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
              <KV label="Account" value={`${accountName(account)} · ${account.accountType}`} />
              <KV label="Method" value={practice ? 'Demo balance' : (methodMeta?.label ?? method)} />
              <KV label="Amount" value={moneyIn(amount || '0', currency)} mono strong />
              <KV label="Fees" value={moneyIn(0, currency)} mono />
              <KV label="Receive" value={moneyIn(amount || '0', currency)} mono />
              {!practice && chosen ? <KV label="Send to" value={`${chosen.label ?? chosen.type} · ${chosen.masked ?? '—'}`} /> : null}
            </View>
            <Notice tone="success" icon={<ShieldGlyph color={colors.up} size={16} />}>
              {practice
                ? 'Demo withdrawals are processed instantly.'
                : `Funds will be locked immediately on submit. Admin verifies and releases within ${processing}.`}
            </Notice>
          </View>
        ) : null}

        <WizardFooter
          first={index === 0}
          onCancel={() => nav.go('overview')}
          onBack={() => setStep(Math.max(0, index - 1))}
          primaryLabel={
            index < steps.length - 1
              ? 'Continue →'
              : practice
                ? `Withdraw ${moneyIn(n, currency)} instantly`
                : `Request Withdrawal of ${moneyIn(n, currency)}`
          }
          onPrimary={() => (index < steps.length - 1 ? setStep(index + 1) : void submit())}
          primaryDisabled={!canNext}
          busy={busy}
          note={practice ? 'Demo withdrawals are processed instantly' : `Withdrawals are processed manually within ${processing}`}
        />
      </FCard>

      <FCard>
        <CardHeader title="Recent Withdrawals" count={withdrawals.length} />
        {withdrawals.length === 0 ? (
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            No withdrawals
          </AppText>
        ) : (
          withdrawals.slice(0, 20).map((w) => (
            <View key={w.id} style={[styles.wRow, { borderTopColor: colors.border }]}>
              <View style={styles.flex}>
                <AppText variant="label" weight="700" numeric>
                  {moneyIn(w.amount, w.currency)}
                </AppText>
                <AppText variant="caption" tone="tertiary" numberOfLines={1}>
                  {w.method} · {fmtDay(w.createdAt)}
                  {w.destination ? ` · ${w.destination}` : ''}
                </AppText>
              </View>
              <StatusBadge status={w.status} raw />
            </View>
          ))
        )}
      </FCard>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  stack: { gap: spacing.lg },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  center: { textAlign: 'center' },
  selfStart: { alignSelf: 'flex-start' },
  errorBody: { gap: spacing.md },
  hero: { borderWidth: 1, borderRadius: 12, padding: spacing.lg, gap: spacing.md },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  also: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.md,
  },
  chip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  converter: { borderWidth: 1, borderRadius: 12, padding: spacing.lg, gap: spacing.md },
  give: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, borderRadius: 8, padding: spacing.md },
  row2: { flexDirection: 'row', gap: spacing.md },
  summary: { flexDirection: 'row', gap: spacing.md, borderRadius: 12, padding: spacing.lg },
  fx: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderRadius: 10, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  review: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: spacing.xl, gap: spacing.md },
  wRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
});
