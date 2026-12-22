/**
 * "Manage accounts" opens the linked broker accounts alone.
 *
 * The Broker Terminal has three tabs — Trade, Portfolio, Accounts — and lands
 * on Trade once an account can take orders (as the web terminal does). The
 * drawer's "Manage accounts" link under the account line is about the accounts
 * themselves, so it opens its own route, BrokerAccounts: the same screen with
 * neither the Trade nor the Portfolio tab. Those stay in the Broker Terminal.
 */
import * as fs from 'fs';
import * as path from 'path';

const read = (rel: string): string =>
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

const DRAWER = read('navigation/DrawerContent.tsx');
const SCREEN = read('screens/brokers/BrokersScreen.tsx');
const TABS = read('navigation/TabNavigator.tsx');
const TYPES = read('navigation/types.ts');

describe('Manage accounts → the accounts alone', () => {
  it('the drawer link opens BrokerAccounts, not the terminal', () => {
    const at = DRAWER.indexOf('accessibilityLabel="Manage broker accounts"');
    const link = DRAWER.slice(at - 300, at);
    expect(link).toContain("go({ kind: 'more', screen: 'BrokerAccounts' })");
  });

  it('BrokerAccounts is a real More-stack route, drawn by the same screen', () => {
    expect(TABS).toContain('<MoreStack.Screen name="BrokerAccounts" component={BrokersScreen} />');
    expect(TYPES).toContain('BrokerAccounts: undefined;');
    expect(DRAWER).toContain("'Brokers' | 'BrokerAccounts'");
  });

  it('the Broker terminal menu item still opens the full terminal', () => {
    expect(DRAWER).toContain("{ key: 'brokers', label: 'Broker terminal', Icon: BrokerIcon, to: { kind: 'more', screen: 'Brokers' } }");
    expect(TYPES).toContain('Brokers: undefined;');
  });

  it('on BrokerAccounts there is no tab bar and no landing on Trade', () => {
    expect(SCREEN).toContain("const accountsOnly = route.name === 'BrokerAccounts';");
    expect(SCREEN).toContain('{blocked || accountsOnly ? null : (');
    expect(SCREEN).toContain('const landedOnTrade = useRef(accountsOnly);');
    // The only other way off Accounts is a tab — and the tab bar is the line above.
    const setTabs = SCREEN.match(/setTab\(/g) ?? [];
    expect(setTabs).toHaveLength(2); // the Trade landing, and "Go to Accounts"
  });

  it('BrokerAccounts starts no broker stream and listens to no order events', () => {
    expect(SCREEN).toContain('if (accountsOnly || !tradableCode || streamAsked.current.has(tradableCode)) return;');
    expect(SCREEN).toContain('if (accountsOnly || !tradableCode) return undefined;');
  });

  it('the old tab/at route params are gone', () => {
    expect(SCREEN).not.toContain('route?.params?.tab');
    expect(DRAWER).not.toContain('params: to.params');
  });
});
