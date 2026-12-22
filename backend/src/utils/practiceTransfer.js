/**
 * Practice money never crosses into real money — the server side of a rule
 * the Transfer form states ("DEMO / VIRTUAL accounts … aren't allowed on
 * either side of an internal transfer") but which POST /wallet/transfers did
 * not enforce.
 *
 * A DEMO / VIRTUAL account is seeded with play balance on request — up to
 * 1,000,000 (userController DEMO_SEED_CAP). With no check here, that play
 * balance could be moved into a live account, the Main Wallet or the Bonus
 * Wallet and withdrawn as real money. The other direction strands real money
 * in an account that is not real. Hiding demo accounts in a picker is not a
 * control: the endpoint takes any account id the user owns.
 *
 * `from` / `to` are TradingAccount documents, or null for the Main / Bonus
 * wallet sentinels ('subscription' / 'bonus'), which are always real money.
 */

const PRACTICE_ACCOUNT_TYPES = Object.freeze(['DEMO', 'VIRTUAL']);

const isPracticeAccount = (account) => !!account && PRACTICE_ACCOUNT_TYPES.includes(account.accountType);

/** Null when the transfer may go ahead, else why not — { status, code, message }. */
function practiceTransferRefusal(from, to) {
  if (!isPracticeAccount(from) && !isPracticeAccount(to)) return null;
  return {
    status: 403,
    code: 'DEMO_TRANSFER_FORBIDDEN',
    message: 'Demo accounts use practice money and cannot send or receive transfers.',
  };
}

module.exports = { PRACTICE_ACCOUNT_TYPES, isPracticeAccount, practiceTransferRefusal };
