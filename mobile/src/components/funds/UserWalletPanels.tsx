import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { DEFAULT_RAILS } from '@/api/wallet.api';
import { Button } from '@/components/common/Button';
import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { ProofImage } from '@/services/proofImage';
import { useAccountStore } from '@/store/accountStore';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import type { NormalisedError } from '@/types/api';
import { currencySymbol } from '@/utils/format';
import {
  TRADING_METHOD_ID,
  accountBalanceIn,
  accountName,
  isPractice,
  mainDepositMethods,
  mainPresets,
  moneyIn,
  openPayoutTypes,
  rateOr,
} from '@/utils/funds';

import { CloseGlyph } from './FundsIcons';
import {
  AmountField,
  ChoiceCard,
  FCard,
  FInput,
  KV,
  LinkText,
  Notice,
  PresetRow,
  SelectField,
  StepBar,
  Tag,
} from './FundsUI';
import { PayToCard, ProofPicker } from './PayToCard';
import { WithdrawalMethodPicker } from './WithdrawalMethods';

/**
 * The Main and Bonus wallets' own forms (the web's WithdrawModal and the
 * Main Wallet's DepositModal), laid out inline so their fields stay above the
 * keyboard in the hub's scroll.
 */

const PanelHead = ({ title, onClose }: { title: string; onClose: () => void }): React.JSX.Element => {
  const { colors } = useTheme();
  return (
    <View style={styles.head}>
      <AppText variant="heading" weight="700" style={styles.flex}>
        {title}
      </AppText>
      <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
        <CloseGlyph color={colors.textTertiary} size={18} />
      </Pressable>
    </View>
  );
};

/** A server refusal, in the words the web uses for the two it names. */
const withdrawMessage = (e: NormalisedError): string => {
  if (e.code === 'KYC_REQUIRED') return 'Complete KYC verification first (Profile → KYC).';
  if (e.code === 'WITHDRAWAL_METHOD_REQUIRED') return 'Add and verify a withdrawal method first.';
  return e.message;
};

/**
 * Cash out of the Main or Bonus wallet: an amount and a SAVED VERIFIED
 * destination. The balance is held and a PENDING request goes to the admin
 * queue — approved is paid out, rejected is refunded. No free-text
 * destination, by design: the server refuses one on all three withdrawal
 * endpoints, through one gate.
 */
export const UserWalletWithdrawPanel = memo(function UserWalletWithdrawPanel({
  wallet,
  currency,
  balance,
  onClose,
  onManage,
}: {
  wallet: 'main' | 'bonus';
  currency: string;
  balance: number;
  onClose: () => void;
  onManage: () => void;
}) {
  const rails = useWalletStore(useShallow((s) => s.rails));
  const mainWithdraw = useWalletStore((s) => s.mainWithdraw);
  const bonusWithdraw = useWalletStore((s) => s.bonusWithdraw);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const [amount, setAmount] = useState('');
  const [methodId, setMethodId] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Only the rails the admin still pays out on — `withdrawalEnabled`, a
  // separate switch from the deposit one.
  const allowTypes = useMemo(() => openPayoutTypes(rails), [rails]);

  const n = Number(amount);
  const amountValid = Number.isFinite(n) && n > 0 && n <= balance;
  const canSubmit = amountValid && !!methodId;

  const submit = useCallback(async () => {
    if (!amountValid) {
      setError(n > balance ? 'Amount exceeds your balance' : 'Enter a valid amount');
      return;
    }
    if (!methodId) {
      setError('Choose a verified withdrawal method');
      return;
    }
    setError(null);
    try {
      // The destination is NOT sent — only which saved method. The server
      // resolves where the money goes; nothing typed here decides it.
      const req = { amount, withdrawalMethodId: methodId };
      await (wallet === 'main' ? mainWithdraw(req) : bonusWithdraw(req));
      show({ tone: 'accent', title: 'Withdrawal requested — pending admin approval' });
      onClose();
    } catch (e) {
      setError(withdrawMessage(e as NormalisedError));
    }
  }, [amount, amountValid, balance, bonusWithdraw, mainWithdraw, methodId, n, onClose, show, wallet]);

  return (
    <FCard border="#3B82F6">
      <PanelHead title={wallet === 'main' ? 'Withdraw from Main Wallet' : 'Withdraw from Bonus Wallet'} onClose={onClose} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <AmountField
        label={`Amount (${currency})`}
        value={amount}
        onChange={setAmount}
        currency={currency}
        hint={`Available: ${moneyIn(balance, currency)}`}
        error={amount && n > balance ? 'Amount exceeds your balance' : null}
      />
      {/* The whole balance, as the web sends it — NOT rounded to cents:
          rounding 12.345 up to 12.35 asked for more than the wallet holds,
          and this form then refused its own MAX. */}
      <LinkText label="MAX" onPress={() => setAmount(String(balance))} />
      <View style={styles.block}>
        <AppText variant="micro" tone="tertiary" weight="700" uppercase>
          Send to
        </AppText>
        <AppText variant="caption" tone="tertiary">
          Only destinations you have registered and had verified. Manage them under Withdrawal Methods.
        </AppText>
        <WithdrawalMethodPicker value={methodId} onChange={setMethodId} onManage={onManage} allowTypes={allowTypes} />
      </View>
      <Notice tone="info">
        Withdrawals are reviewed by our team. The amount is held immediately, paid out on approval, and automatically
        refunded if rejected.
      </Notice>
      <View style={styles.row2}>
        <Button label="Cancel" variant="secondary" onPress={onClose} style={styles.flex} />
        <Button label={busy ? 'Submitting…' : 'Request Withdrawal'} onPress={() => void submit()} disabled={!canSubmit} loading={busy} style={styles.flex} />
      </View>
    </FCard>
  );
});

const STEPS = [
  { id: 'method', label: 'Method' },
  { id: 'amount', label: 'Amount' },
  { id: 'proof', label: 'Proof' },
  { id: 'review', label: 'Review' },
] as const;

/**
 * Add funds to the Main Wallet — Method → Amount → Proof → Review.
 *
 * A manual rail creates a PENDING deposit an admin verifies against the
 * proof; the trading-account transfer is instant, debiting a REAL trading
 * account and crediting this wallet in one step.
 */
export const MainDepositPanel = memo(function MainDepositPanel({
  currency,
  onClose,
}: {
  currency: string;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const balances = useWalletStore(useShallow((s) => s.balances));
  const rails = useWalletStore(useShallow((s) => s.rails));
  const railsLoaded = useWalletStore((s) => s.railsLoaded);
  const fxRate = useWalletStore((s) => s.fxRate);
  const transferIn = useWalletStore((s) => s.mainTransferIn);
  const manualDeposit = useWalletStore((s) => s.mainManualDeposit);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const methods = useMemo(() => mainDepositMethods(railsLoaded ? rails : DEFAULT_RAILS), [rails, railsLoaded]);
  const realAccounts = useMemo(
    () => accounts.filter((a) => !isPractice(a.accountType) && a.isActive !== false),
    [accounts],
  );

  const [step, setStep] = useState(0);
  const [methodId, setMethodId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [txReference, setTxReference] = useState('');
  const [senderName, setSenderName] = useState('');
  const [senderUpiId, setSenderUpiId] = useState('');
  const [senderBankAccount, setSenderBankAccount] = useState('');
  const [proof, setProof] = useState<ProofImage | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (sourceId && realAccounts.some((a) => a.id === sourceId)) return;
    setSourceId(realAccounts[0]?.id ?? '');
  }, [realAccounts, sourceId]);

  const method = methods.find((m) => m.id === methodId) ?? null;
  const trading = method?.id === TRADING_METHOD_ID;
  const n = Number(amount);
  const symbol = currencySymbol(currency) || `${currency} `;
  const rate = rateOr(fxRate);

  const canNext = ((): boolean => {
    if (step === 0) return !!method;
    if (step === 1) return Number.isFinite(n) && n > 0 && (!method?.min || n >= method.min);
    if (step === 2) return trading ? !!sourceId : !!txReference.trim() && !!proof;
    return true;
  })();

  const submit = useCallback(async () => {
    if (!method) return;
    if (!Number.isFinite(n) || n <= 0) {
      setError('Enter a positive amount');
      return;
    }
    setError(null);
    try {
      if (trading) {
        if (!sourceId) {
          setError('Pick a trading account');
          return;
        }
        await transferIn({ amount: String(n), sourceAccountId: sourceId });
        show({ tone: 'accent', title: `${moneyIn(n, currency)} moved to Main Wallet` });
      } else {
        if (!txReference.trim()) {
          setError('Transaction reference is required');
          return;
        }
        if (!proof) {
          setError('Upload a payment screenshot');
          return;
        }
        await manualDeposit({
          amount: String(n),
          currency,
          method: method.id,
          txReference: txReference.trim(),
          ...(senderName.trim() ? { senderName: senderName.trim() } : {}),
          ...(senderUpiId.trim() ? { senderUpiId: senderUpiId.trim() } : {}),
          ...(senderBankAccount.trim() ? { senderBankAccount: senderBankAccount.trim() } : {}),
          screenshot: proof.dataUrl,
          screenshotMimeType: proof.mimeType,
        });
        show({ tone: 'accent', title: 'Deposit submitted — pending admin verification' });
      }
      onClose();
    } catch (e) {
      const err = e as NormalisedError;
      setError(err.code === 'NO_REAL_ACCOUNT' ? 'Open a real trading account first.' : err.message);
    }
  }, [currency, manualDeposit, method, n, onClose, proof, senderBankAccount, senderName, senderUpiId, show, sourceId, trading, transferIn, txReference]);

  return (
    <FCard border={colors.accent}>
      <PanelHead title="Add funds to Main Wallet" onClose={onClose} />
      <StepBar steps={STEPS} index={step} />
      {error ? <Notice tone="danger">{error}</Notice> : null}

      {step === 0 ? (
        <View style={styles.block}>
          <AppText variant="caption" tone="tertiary">
            Pick how you want to fund this wallet.
          </AppText>
          {methods.map((m) => (
            <ChoiceCard
              key={m.id}
              selected={m.id === methodId}
              onPress={() => setMethodId(m.id)}
              title={m.label}
              sub={m.sub}
              badge={m.kind === 'instant' ? <Tag label="Instant" tone="up" /> : null}
            />
          ))}
        </View>
      ) : null}

      {step === 1 && method ? (
        <View style={styles.block}>
          <AmountField value={amount} onChange={setAmount} currency={currency} hint={`Minimum ${symbol}${method.min}`} />
          <PresetRow
            options={mainPresets(method.min).map((q) => ({ key: String(q), label: `${symbol}${q}`, selected: amount === String(q) }))}
            onPick={setAmount}
          />
        </View>
      ) : null}

      {step === 2 && method && trading ? (
        <View style={styles.block}>
          {realAccounts.length === 0 ? (
            <Notice tone="warning">No real trading account yet. Open one from Account Details first.</Notice>
          ) : (
            <SelectField
              label="From trading account"
              value={sourceId}
              options={realAccounts.map((a) => ({
                value: a.id,
                label: `${accountName(a)} · ${moneyIn(accountBalanceIn(balances, a.id, a.baseCurrency, rate), a.baseCurrency)}`,
              }))}
              onChange={setSourceId}
            />
          )}
        </View>
      ) : null}

      {step === 2 && method && !trading ? (
        <View style={styles.block}>
          <PayToCard rail={method.rail} label={method.label} />
          <Notice tone="info">
            {`Send ${moneyIn(n || 0, currency)} via ${method.label} to the details above, then upload proof. An admin will verify and credit your Main Wallet.`}
          </Notice>
          <FInput
            label="Transaction reference *"
            value={txReference}
            onChange={setTxReference}
            placeholder={method.id === 'UPI' ? 'UPI reference number' : method.id === 'BANK' ? 'NEFT / IMPS / UTR number' : method.id === 'CRYPTO' ? 'Transaction hash' : 'Transaction ID'}
            autoCapitalize="characters"
            mono
          />
          {method.id === 'UPI' ? (
            <FInput label="Sender UPI ID" value={senderUpiId} onChange={setSenderUpiId} placeholder="username@upi" mono />
          ) : null}
          {method.id === 'BANK' ? (
            <FInput
              label="Sender bank a/c (last 4)"
              value={senderBankAccount}
              onChange={(v) => setSenderBankAccount(v.replace(/\D/g, ''))}
              placeholder="1234"
              keyboardType="number-pad"
              maxLength={4}
              mono
            />
          ) : null}
          <FInput label="Sender name (optional)" value={senderName} onChange={setSenderName} placeholder="Name on the source account" autoCapitalize="words" />
          <ProofPicker value={proof} onChange={setProof} />
        </View>
      ) : null}

      {step === 3 && method ? (
        <View style={styles.block}>
          <KV label="Method" value={method.label} />
          <KV label="Amount" value={moneyIn(n || 0, currency)} mono strong />
          {trading ? (
            <KV label="From" value={realAccounts.find((a) => a.id === sourceId)?.nickname ?? realAccounts.find((a) => a.id === sourceId)?.accountNumber ?? '—'} />
          ) : (
            <>
              <KV label="Reference" value={txReference} mono />
              <KV label="Proof" value={proof ? 'Attached' : 'Missing'} tone={proof ? 'up' : 'down'} />
            </>
          )}
          <AppText variant="caption" tone="tertiary">
            {trading
              ? 'Funds transfer instantly. Your trading wallet is debited and Main Wallet credited in one step.'
              : "Submission goes to admin for verification. You'll get a notification when the deposit is credited."}
          </AppText>
        </View>
      ) : null}

      <View style={styles.row2}>
        <Button
          label={step === 0 ? 'Cancel' : '← Back'}
          variant="secondary"
          onPress={step === 0 ? onClose : () => setStep((s) => Math.max(0, s - 1))}
          disabled={busy}
          style={styles.back}
        />
        {step < 3 ? (
          <Button label="Continue →" onPress={() => setStep((s) => Math.min(3, s + 1))} disabled={!canNext} style={styles.flex} />
        ) : (
          <Button
            label={busy ? 'Submitting…' : trading ? `Transfer ${moneyIn(n || 0, currency)}` : 'Submit deposit'}
            onPress={() => void submit()}
            loading={busy}
            style={styles.flex}
          />
        )}
      </View>
    </FCard>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  block: { gap: spacing.md },
  row2: { flexDirection: 'row', gap: spacing.md },
  back: { minWidth: 96 },
});
