import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { DEFAULT_RAILS } from '@/api/wallet.api';
import { AppText } from '@/components/common/Text';
import { DepositGlyph, ShieldGlyph } from '@/components/funds/FundsIcons';
import {
  AmountField,
  ChoiceCard,
  FCard,
  FInput,
  Initials,
  KV,
  Notice,
  PresetRow,
  StepBar,
  StepTitle,
  SummaryCell,
  TINT,
  Tag,
  WizardFooter,
  WizardHeader,
} from '@/components/funds/FundsUI';
import { PayToCard, ProofPicker } from '@/components/funds/PayToCard';
import { RazorpayCheckout, type RazorpaySuccess } from '@/components/funds/RazorpayCheckout';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { ProofImage } from '@/services/proofImage';
import { useAccountStore } from '@/store/accountStore';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import type { RazorpayOrder } from '@/types/wallet';
import { currencySymbol, groupThousands } from '@/utils/format';
import {
  DEPOSIT_CURRENCIES,
  RAZORPAY_ID,
  TX_REFERENCE_MIN,
  accountBalanceIn,
  accountName,
  amountUsd as toAmountUsd,
  belowMinDeposit as isBelowMin,
  convertAmount,
  depositMethods,
  depositPresets,
  depositSteps,
  isPractice,
  money,
  moneyIn,
  planMinUsd as tierMinUsd,
  rateOr,
} from '@/utils/funds';

import type { FundsNav } from './nav';
import { useSiteContentStore } from '@/store/siteContentStore';

/**
 * Add Funds — the web's InlineDepositFlow, step for step:
 * Account → Payment Method → Amount → Upload Proof → Confirmation.
 *
 * A practice account and a Razorpay payment skip the proof step: the first
 * credits at once with no money collected, the second is proven by the
 * gateway's signature instead of a screenshot.
 */
export const DepositView = memo(function DepositView({ nav, onDone }: { nav: FundsNav; onDone: () => void }) {
  const { colors } = useTheme();
  // Admin → Service Times.
  const review = useSiteContentStore((s) => s.serviceTimes.depositReview);
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const plans = useAccountStore(useShallow((s) => s.plans));
  const balances = useWalletStore(useShallow((s) => s.balances));
  const rails = useWalletStore(useShallow((s) => s.rails));
  const railsLoaded = useWalletStore((s) => s.railsLoaded);
  const fxRate = useWalletStore((s) => s.fxRate);
  const submitDeposit = useWalletStore((s) => s.submitDeposit);
  const startRazorpay = useWalletStore((s) => s.startRazorpay);
  const verifyRazorpay = useWalletStore((s) => s.verifyRazorpay);
  const show = useToastStore((s) => s.show);

  // A REAL account by default — it is the user's actual money flow.
  const [accountId, setAccountId] = useState(
    () => accounts.find((a) => !isPractice(a.accountType))?.id ?? accounts[0]?.id ?? '',
  );
  const [currency, setCurrency] = useState<string>('INR');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('UPI');
  const [txReference, setTxReference] = useState('');
  const [senderName, setSenderName] = useState('');
  const [senderUpiId, setSenderUpiId] = useState('');
  const [senderBankAccount, setSenderBankAccount] = useState('');
  const [proof, setProof] = useState<ProofImage | null>(null);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<RazorpayOrder | null>(null);

  // Accounts arrive after the view can mount; pick one the first time they do.
  useEffect(() => {
    if (accountId && accounts.some((a) => a.id === accountId)) return;
    setAccountId(accounts.find((a) => !isPractice(a.accountType))?.id ?? accounts[0]?.id ?? '');
  }, [accountId, accounts]);

  // Nothing loaded yet reads as the web's null settings: every fixed rail.
  const methods = useMemo(() => depositMethods(railsLoaded ? rails : DEFAULT_RAILS), [rails, railsLoaded]);

  // A rail the admin has since closed falls back to the first still offered —
  // otherwise the form keeps posting a method nobody is watching for.
  useEffect(() => {
    if (methods.some((m) => m.id === method)) return;
    setMethod(methods[0]?.id ?? RAZORPAY_ID);
  }, [method, methods]);

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const practice = account ? isPractice(account.accountType) : false;
  const live = !!account && !practice;
  const chosen = methods.find((m) => m.id === method) ?? methods[0] ?? null;
  const isRazor = chosen?.id === RAZORPAY_ID;
  const skipProof = practice || isRazor;
  const steps = depositSteps(skipProof);
  const index = Math.min(step, steps.length - 1);
  const stepId = steps[index]?.id;

  const rate = rateOr(fxRate);
  const n = Number(amount) || 0;
  const minUsd = tierMinUsd(plans, account);
  const usd = toAmountUsd(n, currency, rate);
  const belowMin = isBelowMin({ live, planMinUsd: minUsd, amountUsd: usd });

  const canNext = ((): boolean => {
    if (stepId === 'account') return !!accountId;
    if (stepId === 'method') return !!chosen;
    if (stepId === 'amount') return !!amount && n >= (chosen?.min ?? 1) && !belowMin;
    if (stepId === 'proof') {
      return skipProof || (!!proof && txReference.trim().length >= TX_REFERENCE_MIN && !!senderName.trim());
    }
    return true;
  })();

  const finish = useCallback(
    (message: string) => {
      show({ tone: 'accent', title: message });
      onDone();
    },
    [onDone, show],
  );

  const submit = useCallback(async () => {
    if (!account || !chosen) return;
    if (belowMin) {
      setError(`Minimum deposit for ${accountName(account)} is ${money(minUsd)}.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (isRazor) {
        const order = await startRazorpay({ accountId: account.id, currency, amount });
        if (!order.keyId || order.orderId.startsWith('mock_')) {
          // No real gateway behind the server: it answered from its mock
          // provider, whose order ids are `mock_…` — and whose verify
          // approves ANY payment. A missing key alone is not proof, because
          // the server sends the configured key id even in mock mode. Opening
          // nothing and verifying nothing is the only honest thing to do.
          setError('Razorpay is not set up on this server yet. Choose another payment method.');
          return;
        }
        setCheckout(order);
        return;
      }
      await submitDeposit({
        accountId: account.id,
        currency,
        amount,
        method: chosen.id,
        ...(txReference.trim() ? { txReference: txReference.trim() } : {}),
        ...(senderName.trim() ? { senderName: senderName.trim() } : {}),
        ...(method === 'UPI' && senderUpiId.trim() ? { senderUpiId: senderUpiId.trim() } : {}),
        ...(method === 'BANK' && senderBankAccount.trim() ? { senderBankAccount: senderBankAccount.trim() } : {}),
        ...(live && proof ? { screenshot: proof.dataUrl, screenshotMimeType: proof.mimeType } : {}),
      });
      finish(practice ? `${moneyIn(amount, currency)} added to demo account!` : 'Deposit submitted — pending admin verification');
    } catch (e) {
      setError((e as { message?: string }).message ?? 'The deposit was not recorded.');
    } finally {
      setBusy(false);
    }
  }, [account, amount, belowMin, chosen, currency, finish, isRazor, live, method, minUsd, practice, proof, senderBankAccount, senderName, senderUpiId, startRazorpay, submitDeposit, txReference]);

  const onPaid = useCallback(
    async (r: RazorpaySuccess) => {
      setCheckout(null);
      setBusy(true);
      try {
        await verifyRazorpay(r);
        finish(`${moneyIn(amount, currency)} credited`);
      } catch (e) {
        setError((e as { message?: string }).message ?? 'The payment could not be verified.');
      } finally {
        setBusy(false);
      }
    },
    [amount, currency, finish, verifyRazorpay],
  );

  const alt = currency === 'INR' ? 'USD' : 'INR';
  const altAmount = convertAmount(n, currency === 'INR' ? 'INR' : 'USD', alt, rate);
  const symbol = currencySymbol(currency) || `${currency} `;

  return (
    <FCard>
      <WizardHeader
        icon={<DepositGlyph color={TINT.blue} size={20} />}
        tint={TINT.blue}
        title="Add Funds"
        subtitle="Securely add balance to your trading account"
        onSupport={nav.openHelpdesk}
        onClose={() => nav.go('overview')}
      />

      <StepBar steps={steps} index={index} />

      {error ? <Notice tone="danger">{error}</Notice> : null}

      {stepId === 'account' ? (
        <View style={styles.stack}>
          <StepTitle title="Select an account" sub="Choose which trading account to credit." />
          {accounts.length === 0 ? (
            <Notice tone="warning">No trading account yet. Open one from Account Details first.</Notice>
          ) : (
            accounts.map((a) => {
              const liveAcc = !isPractice(a.accountType);
              const ccy = a.baseCurrency || 'USD';
              return (
                <ChoiceCard
                  key={a.id}
                  selected={a.id === accountId}
                  onPress={() => setAccountId(a.id)}
                  icon={<Initials text={accountName(a)} />}
                  title={accountName(a)}
                  badge={<Tag label={liveAcc ? 'Live · Real' : 'Demo'} tone={liveAcc ? 'accent' : 'secondary'} />}
                  sub={a.accountNumber}
                  meta={`Balance ${moneyIn(accountBalanceIn(balances, a.id, ccy, rate), ccy)} · ${ccy}`}
                />
              );
            })
          )}
        </View>
      ) : null}

      {stepId === 'method' ? (
        <View style={styles.stack}>
          <StepTitle title="Choose payment method" sub="Pick how you'd like to fund your account." />
          {methods.map((m) => (
            <ChoiceCard
              key={m.id}
              selected={m.id === chosen?.id}
              onPress={() => setMethod(m.id)}
              title={m.label}
              badge={m.kind === 'instant' ? <Tag label="Instant" tone="accent" /> : null}
              sub={m.sub}
              meta={`Min · ${symbol}${m.min}`}
            />
          ))}
          {live && !isRazor ? <PayToCard rail={chosen?.rail ?? null} label={chosen?.label ?? method} /> : null}
        </View>
      ) : null}

      {stepId === 'amount' ? (
        <View style={styles.stack}>
          <StepTitle title="Enter amount" sub="Pick a preset or enter your own." />
          <PresetRow
            options={[
              ...depositPresets(currency).map((p) => ({ key: String(p), label: `${symbol}${groupThousands(String(p))}`, selected: amount === String(p) })),
              { key: 'custom', label: 'Custom', selected: !!amount && !depositPresets(currency).some((p) => String(p) === amount) },
            ]}
            onPick={(k) => setAmount(k === 'custom' ? '' : k)}
          />
          <AmountField
            label="Custom amount"
            value={amount}
            onChange={setAmount}
            currency={currency}
            currencies={DEPOSIT_CURRENCIES}
            onCurrency={setCurrency}
            hint={chosen ? `Minimum ${symbol}${chosen.min} by ${chosen.label}` : undefined}
          />
          <View style={[styles.summary, { backgroundColor: colors.surfaceAlt }]}>
            <SummaryCell label="You Pay" value={moneyIn(n, currency)} sub={`≈ ${moneyIn(altAmount, alt)}`} />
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
          {belowMin && account ? (
            <Notice tone="danger">
              {`Minimum deposit for the ${accountName(account)} plan is ${money(minUsd)}${currency === 'INR' ? ` (≈ ${moneyIn(Math.round(minUsd * rate), 'INR')})` : ''}. You entered ≈ ${money(usd ?? 0)} — please increase the amount.`}
            </Notice>
          ) : null}
          {practice ? <Notice tone="info">Demo accounts are credited instantly. No payment is collected.</Notice> : null}
        </View>
      ) : null}

      {stepId === 'proof' ? (
        <View style={styles.stack}>
          <StepTitle title="Upload payment proof" sub="A screenshot of the confirmation, plus your transaction reference." />
          <PayToCard rail={chosen?.rail ?? null} label={chosen?.label ?? method} />
          <ProofPicker value={proof} onChange={setProof} />
          <FInput
            label="Transaction reference *"
            value={txReference}
            onChange={setTxReference}
            placeholder="e.g. 4123456789012"
            autoCapitalize="characters"
            mono
            hint={txReference.trim() && txReference.trim().length < TX_REFERENCE_MIN ? `At least ${TX_REFERENCE_MIN} characters` : undefined}
          />
          <FInput label="Your name *" value={senderName} onChange={setSenderName} placeholder="As on bank / UPI" autoCapitalize="words" />
          {method === 'UPI' ? (
            <FInput label="Your UPI ID" value={senderUpiId} onChange={setSenderUpiId} placeholder="yourname@upi" mono />
          ) : null}
          {method === 'BANK' ? (
            <FInput
              label="Bank A/C last 4 digits"
              value={senderBankAccount}
              onChange={(v) => setSenderBankAccount(v.replace(/\D/g, ''))}
              placeholder="1234"
              keyboardType="number-pad"
              maxLength={4}
              mono
            />
          ) : null}
        </View>
      ) : null}

      {stepId === 'confirm' && account ? (
        <View style={styles.stack}>
          <StepTitle title="Review & confirm" sub="Double-check the details before submitting." />
          <View style={[styles.review, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
            <KV label="Account" value={`${accountName(account)} · ${account.accountType}`} />
            <KV label="Method" value={chosen?.label ?? method} />
            <KV label="Amount" value={moneyIn(amount || '0', currency)} mono strong />
            <KV label="Fees" value={moneyIn(0, currency)} mono />
            <KV label="Receive" value={moneyIn(amount || '0', currency)} mono />
            {live && !isRazor ? (
              <>
                <KV label="Reference" value={txReference || '—'} mono />
                <KV label="Sender" value={senderName || '—'} />
              </>
            ) : null}
          </View>
          <Notice tone="success" icon={<ShieldGlyph color={colors.up} size={16} />}>
            {`Your payment is protected with bank-grade encryption. ${live && !isRazor ? `Admin will verify your screenshot within ${review}.` : isRazor ? 'Instant credit — powered by Razorpay.' : 'Demo funds credit instantly.'}`}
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
              ? 'Add to Demo Account'
              : isRazor
                ? `Pay ${moneyIn(n, currency)} via Razorpay`
                : 'Confirm Deposit'
        }
        onPrimary={() => (index < steps.length - 1 ? setStep(index + 1) : void submit())}
        primaryDisabled={!canNext}
        busy={busy}
        note="Your funds are protected with bank-level security"
      />

      {checkout && checkout.keyId && account ? (
        <RazorpayCheckout
          keyId={checkout.keyId}
          orderId={checkout.orderId}
          amount={checkout.amount}
          currency={checkout.currency}
          description={`Deposit to ${accountName(account)}`}
          onSuccess={(r) => void onPaid(r)}
          onDismiss={() => setCheckout(null)}
          onFailure={(message) => {
            setCheckout(null);
            setError(message);
          }}
        />
      ) : null}
    </FCard>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  stack: { gap: spacing.lg },
  summary: { flexDirection: 'row', gap: spacing.md, borderRadius: 12, padding: spacing.lg },
  fx: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderRadius: 10, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  review: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: spacing.xl, gap: spacing.md },
});
