import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { authApi } from '@/api/auth.api';
import { Button } from '@/components/common/Button';
import { Segmented } from '@/components/common/Controls';
import { AppText } from '@/components/common/Text';
import { CheckGlyph, CloseGlyph, PencilGlyph } from '@/components/funds/FundsIcons';
import {
  CardHeader,
  ChoiceCard,
  FCard,
  FInput,
  Initials,
  KV,
  LinkText,
  Notice,
  SelectField,
  TINT,
  Tag,
  ViewTitle,
} from '@/components/funds/FundsUI';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { useAccountStore } from '@/store/accountStore';
import { useAuthStore } from '@/store/authStore';
import { useToastStore } from '@/store/toastStore';
import { useWalletStore } from '@/store/walletStore';
import type { AuthUser } from '@/types/auth';
import { displayEmail } from '@/utils/accountIdentity';
import type { AccountPlan, TradingAccount } from '@/types/trading';
import {
  ACCOUNT_CURRENCIES,
  UNLIMITED_LEVERAGE,
  cleanNickname,
  fmtAccType,
  initials,
  isPractice,
  leverageLabel,
  leverageOptions,
  money,
  newAccountPayload,
  rateOr,
} from '@/utils/funds';
import { rollUpWallets } from '@/utils/walletTotals';

import { BonusWalletLink } from './BonusWalletView';
import { MainWalletLink } from './MainWalletView';
import type { FundsNav } from './nav';

const KYC_META: Record<string, { label: string; tone: 'up' | 'accent' | 'down' }> = {
  APPROVED: { label: 'Verified', tone: 'up' },
  PENDING: { label: 'Under Review', tone: 'accent' },
};

/**
 * Account Details — the web's AccountDetailsView: the profile with its KYC
 * state, every trading account (renamable, one balance each), the two
 * user-level wallets, and the security and profile summaries.
 */
export const AccountDetailsView = memo(function AccountDetailsView({ nav }: { nav: FundsNav }) {
  const signedIn = useAuthStore((s) => s.user);
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const accountsError = useAccountStore((s) => s.error);
  const loadAccounts = useAccountStore((s) => s.loadAccounts);
  const balances = useWalletStore(useShallow((s) => s.balances));
  const fxRate = useWalletStore((s) => s.fxRate);

  // KYC and phone change on the server; read them fresh rather than trusting
  // what the session held at sign-in.
  const [me, setMe] = useState<AuthUser | null>(signedIn);
  const [loadingAccounts, setLoadingAccounts] = useState(accounts.length === 0);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    authApi.me().then(
      (u) => {
        if (!cancelled) setMe(u);
      },
      () => undefined,
    );
    void loadAccounts().finally(() => {
      if (!cancelled) setLoadingAccounts(false);
    });
    return () => {
      cancelled = true;
    };
  }, [loadAccounts]);

  const user = me ?? signedIn;
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.name || 'Trader';
  const kyc = KYC_META[String(user?.kycStatus ?? '').toUpperCase()] ?? { label: 'Not verified', tone: 'down' as const };
  const rate = rateOr(fxRate);

  return (
    <View style={styles.stack}>
      <ViewTitle
        title="Account Details"
        subtitle="Profile, trading accounts, KYC status, and security settings."
        right={<Button label="+ New Account" size="sm" onPress={() => setCreating(true)} />}
      />

      {creating ? <NewAccountPanel onClose={() => setCreating(false)} /> : null}

      <FCard>
        <View style={styles.inline}>
          <Initials text={initials(fullName)} size={60} tint={TINT.blue} round />
          <View style={styles.flex}>
            <AppText variant="heading" weight="700">
              {fullName}
            </AppText>
            <AppText variant="caption" tone="secondary" numberOfLines={1}>
              {displayEmail(user?.email) ?? '—'}
            </AppText>
            <Tag label={`KYC · ${kyc.label}`} tone={kyc.tone} />
          </View>
        </View>
        <LinkText label="Edit profile →" onPress={nav.openProfile} />
      </FCard>

      <FCard>
        <CardHeader title="Trading Accounts" count={accounts.length} action={{ label: 'Transfer funds →', onPress: () => nav.go('transfer') }} />
        {loadingAccounts && accounts.length === 0 ? (
          // Not "No accounts yet": until the call answers nobody knows, and
          // guessing "none" invites a duplicate account.
          <AppText variant="caption" tone="tertiary" style={styles.center}>
            Loading accounts…
          </AppText>
        ) : accounts.length === 0 && accountsError ? (
          <View style={styles.centerBox}>
            <AppText variant="label" weight="700">
              Couldn’t load your accounts
            </AppText>
            <AppText variant="caption" tone="tertiary" style={styles.center}>
              The request failed — your accounts are safe. Try again.
            </AppText>
            <Button label="Retry" size="sm" variant="secondary" onPress={() => void loadAccounts()} />
          </View>
        ) : accounts.length === 0 ? (
          <View style={styles.centerBox}>
            <AppText variant="label" weight="700">
              No accounts yet
            </AppText>
            <AppText variant="caption" tone="tertiary">
              Create your first trading account to start.
            </AppText>
            <Button label="+ Create Account" size="sm" onPress={() => setCreating(true)} />
          </View>
        ) : (
          accounts.map((a) => (
            <AccountCard
              key={a.id}
              account={a}
              balanceUsd={rollUpWallets(balances, { accountId: a.id, baseCurrency: 'USD', fxRate: rate }).balance}
              onPlans={nav.openPlans}
            />
          ))
        )}
      </FCard>

      <MainWalletLink onOpen={() => nav.go('subscription')} />
      <BonusWalletLink onOpen={() => nav.go('bonus')} />

      <FCard>
        <CardHeader title="Security" />
        <View style={styles.between}>
          <AppText variant="label">Two-Factor Authentication</AppText>
          <Tag label={user?.twoFactorEnabled ? 'Enabled' : 'Disabled'} tone={user?.twoFactorEnabled ? 'up' : 'down'} />
        </View>
        <View style={styles.between}>
          <AppText variant="label">Password</AppText>
          <LinkText label="Change →" onPress={nav.openProfile} />
        </View>
        <View style={styles.between}>
          <AppText variant="label">Login alerts</AppText>
          <Tag label="Active" tone="up" />
        </View>
      </FCard>

      <FCard>
        <CardHeader title="Profile" />
        <KV label="Name" value={fullName} />
        <KV label="Email" value={displayEmail(user?.email) ?? '—'} />
        <KV label="Phone" value={user?.phone || '—'} />
      </FCard>
    </View>
  );
});

const AccountCard = memo(function AccountCard({
  account,
  balanceUsd,
  onPlans,
}: {
  account: TradingAccount;
  balanceUsd: number;
  onPlans: () => void;
}) {
  const { colors } = useTheme();
  const rename = useWalletStore((s) => s.renameAccount);
  const show = useToastStore((s) => s.show);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  const live = !isPractice(account.accountType);
  const suspended = !!account.planSuspendedAt;
  const display = account.nickname || account.accountNumber;

  const save = useCallback(async () => {
    const cleaned = cleanNickname(name);
    if (!cleaned.ok) {
      show({ tone: 'down', title: cleaned.reason });
      return;
    }
    setSaving(true);
    try {
      await rename(account.id, cleaned.value);
      show({ tone: 'accent', title: 'Account renamed' });
      setEditing(false);
    } catch (e) {
      show({ tone: 'down', title: 'Not renamed', message: (e as { message?: string }).message });
    } finally {
      setSaving(false);
    }
  }, [account.id, name, rename, show]);

  return (
    <View
      style={[
        styles.acc,
        { borderColor: suspended ? colors.warning : colors.border, backgroundColor: suspended ? colors.warningSoft : colors.surface },
      ]}
    >
      <View style={styles.between}>
        <Initials text={display} size={40} tint={live ? TINT.indigo : TINT.blue} />
        <View style={styles.tags}>
          {suspended ? <Tag label="Suspended" tone="warning" /> : null}
          <Tag label={live ? 'Live · Real' : account.accountType} tone={live ? 'up' : 'accent'} />
        </View>
      </View>

      {editing ? (
        <View style={[styles.rename, { borderColor: colors.accent, backgroundColor: colors.surfaceAlt }]}>
          <TextInput
            value={name}
            onChangeText={setName}
            autoFocus
            maxLength={40}
            placeholder="Account name"
            placeholderTextColor={colors.textTertiary}
            style={[styles.renameInput, { color: colors.text }]}
            onSubmitEditing={() => void save()}
            returnKeyType="done"
          />
          <Pressable onPress={() => void save()} disabled={saving} hitSlop={8} accessibilityLabel="Save name">
            <CheckGlyph color={colors.up} size={16} />
          </Pressable>
          <Pressable onPress={() => setEditing(false)} hitSlop={8} accessibilityLabel="Cancel">
            <CloseGlyph color={colors.textTertiary} size={16} />
          </Pressable>
        </View>
      ) : (
        <View style={styles.inline}>
          <AppText variant="label" weight="700" numberOfLines={1} style={styles.shrink}>
            {display}
          </AppText>
          <Pressable
            onPress={() => {
              setName(display);
              setEditing(true);
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Rename account"
          >
            <PencilGlyph color={colors.textTertiary} size={13} />
          </Pressable>
        </View>
      )}
      <AppText variant="caption" tone="tertiary" numeric>
        {account.accountNumber}
      </AppText>

      {suspended ? (
        <AppText variant="caption" tone="warning">
          Over plan limit. Trading paused; you can still withdraw funds and view the last 3 months of history.{' '}
          <AppText variant="caption" tone="warning" weight="700" onPress={onPlans}>
            Upgrade plan
          </AppText>
        </AppText>
      ) : null}

      <View style={[styles.balance, { backgroundColor: colors.surfaceSunken }]}>
        <AppText variant="micro" tone="tertiary" weight="700" uppercase>
          Balance
        </AppText>
        <AppText variant="label" weight="700" numeric>
          {money(balanceUsd)}
        </AppText>
      </View>
      <View style={styles.row2}>
        <View style={styles.flex}>
          <AppText variant="micro" tone="tertiary" weight="700" uppercase>
            Type
          </AppText>
          <AppText variant="label" weight="700" numberOfLines={1}>
            {fmtAccType(account.accountType)}
          </AppText>
        </View>
        <View style={styles.flex}>
          <AppText variant="micro" tone="tertiary" weight="700" uppercase>
            Leverage
          </AppText>
          <AppText variant="label" weight="700" numeric>
            {leverageLabel(account.leverage)}
          </AppText>
        </View>
      </View>
    </View>
  );
});

/**
 * A new trading account — the web's two pages (pick a tier, then configure)
 * as one panel. A demo account is always 1:Unlimited with a practice seed; a
 * real one takes the tier's leverage cap.
 */
const NewAccountPanel = memo(function NewAccountPanel({ onClose }: { onClose: () => void }) {
  const { colors } = useTheme();
  const plans = useAccountStore(useShallow((s) => s.plans));
  const accounts = useAccountStore(useShallow((s) => s.accounts));
  const create = useWalletStore((s) => s.createAccount);
  const busy = useWalletStore((s) => s.submitting);
  const show = useToastStore((s) => s.show);

  const tiers = useMemo(
    () => Object.values(plans).filter((p) => p.code !== 'DEMO').sort((a, b) => a.sortOrder - b.sortOrder),
    [plans],
  );
  const [code, setCode] = useState(tiers[0]?.code ?? '');
  const [mode, setMode] = useState<'REAL' | 'DEMO'>('REAL');
  const [nickname, setNickname] = useState('');
  const [baseCurrency, setBaseCurrency] = useState<string>('USD');
  const [leverage, setLeverage] = useState<number>(UNLIMITED_LEVERAGE);
  const [error, setError] = useState<string | null>(null);

  const plan: AccountPlan | null = tiers.find((t) => t.code === code) ?? tiers[0] ?? null;
  const cap = mode === 'DEMO' ? null : (plan?.maxLeverage ?? null);

  // The tier's cap is the default; a demo account snaps to Unlimited.
  //
  // Keyed on the tier's VALUES, not the plan object: every account reload
  // (focus, pull-to-refresh, a rename) hands the store new plan objects, and
  // keying on the object snapped a leverage the trader had just picked back
  // to the cap — which "Create" then posted.
  const planCode = plan?.code;
  const planName = plan?.name;
  const planCap = plan?.maxLeverage ?? null;
  useEffect(() => {
    if (!planCode || !planName) return;
    setLeverage(mode === 'DEMO' ? UNLIMITED_LEVERAGE : (planCap ?? UNLIMITED_LEVERAGE));
    setNickname((cur) => {
      const defaults = [planName, `${planName} Practice`];
      return !cur || defaults.includes(cur) ? (mode === 'DEMO' ? `${planName} Practice` : planName) : cur;
    });
  }, [mode, planCap, planCode, planName]);

  const usage = accounts.filter((a) => a.accountType === plan?.code).length;

  const submit = useCallback(async () => {
    if (!plan) return;
    setError(null);
    try {
      await create(newAccountPayload({ plan, mode, nickname, baseCurrency, leverage }));
      show({ tone: 'accent', title: `${mode === 'DEMO' ? 'Demo' : plan.name} account created` });
      onClose();
    } catch (e) {
      setError((e as { message?: string }).message ?? 'The account was not created.');
    }
  }, [baseCurrency, create, leverage, mode, nickname, onClose, plan, show]);

  return (
    <FCard border={colors.accent}>
      <View style={styles.between}>
        <AppText variant="heading" weight="700">
          New trading account
        </AppText>
        <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
          <CloseGlyph color={colors.textTertiary} size={18} />
        </Pressable>
      </View>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {tiers.length === 0 || !plan ? (
        <Notice tone="warning">Account tiers are not available right now. Try again in a moment.</Notice>
      ) : (
        <>
          <AppText variant="micro" tone="tertiary" weight="700" uppercase>
            Tier
          </AppText>
          {tiers.map((t) => (
            <ChoiceCard
              key={t.code}
              selected={t.code === plan.code}
              onPress={() => setCode(t.code)}
              title={t.name}
              badge={t.badge ? <Tag label={t.badge} tone="accent" /> : null}
              sub={t.description ?? undefined}
              meta={`Min ${money(t.minDeposit ?? 0)} · ${t.maxLeverage ? `1:${t.maxLeverage}` : '1:Unlimited'}${t.feeDisplay ? ` · ${t.feeDisplay}` : ''}`}
            />
          ))}
          {usage > 0 ? <Tag label={`✓ ${usage} active`} tone="up" /> : null}

          <AppText variant="micro" tone="tertiary" weight="700" uppercase>
            Account mode
          </AppText>
          <Segmented
            options={[
              { value: 'REAL', label: 'Real Account' },
              { value: 'DEMO', label: 'Demo Account' },
            ]}
            value={mode}
            onChange={setMode}
          />
          <AppText variant="caption" tone="tertiary">
            {mode === 'DEMO'
              ? 'Virtual funds, no real deposit. Demo accounts skip tier rules and start with $100,000 virtual seed.'
              : 'Trade with deposited funds. Tier rules (leverage cap, fees, restrictions) apply.'}
          </AppText>

          <FInput label="Nickname" value={nickname} onChange={setNickname} placeholder={plan.name} autoCapitalize="words" maxLength={40} />
          <SelectField
            label="Base currency"
            value={baseCurrency}
            options={ACCOUNT_CURRENCIES.map((c) => ({ value: c, label: c }))}
            onChange={setBaseCurrency}
          />
          {mode === 'DEMO' ? (
            <KV label="Leverage" value="1:Unlimited (fixed)" />
          ) : (
            <SelectField
              label="Leverage"
              value={String(leverage)}
              options={leverageOptions(cap).map((o) => ({
                value: String(o.value),
                label: `${leverageLabel(o.value)}${o.locked ? '  🔒' : ''}`,
                disabled: o.locked,
              }))}
              onChange={(v) => setLeverage(Number(v))}
              sheetTitle="Leverage"
            />
          )}
          {cap !== null ? (
            <AppText variant="caption" tone="tertiary">
              This tier caps leverage at 1:{cap} — options above are locked.
            </AppText>
          ) : null}

          <View style={styles.row2}>
            <Button label="Cancel" variant="secondary" onPress={onClose} style={styles.flex} />
            <Button
              label={busy ? 'Creating…' : mode === 'DEMO' ? 'Create Demo Account' : 'Create Real Account'}
              onPress={() => void submit()}
              loading={busy}
              style={styles.flex}
            />
          </View>
        </>
      )}
    </FCard>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  stack: { gap: spacing.lg },
  center: { textAlign: 'center' },
  centerBox: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.lg },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  tags: { flexDirection: 'row', gap: spacing.xs },
  row2: { flexDirection: 'row', gap: spacing.md },
  acc: { borderWidth: 1.5, borderRadius: 14, padding: spacing.lg, gap: spacing.sm },
  rename: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderRadius: 8, paddingHorizontal: spacing.md },
  renameInput: { flex: 1, paddingVertical: spacing.sm, fontSize: 14, fontWeight: '700' },
  balance: { borderRadius: 10, padding: spacing.md, gap: 2 },
});
