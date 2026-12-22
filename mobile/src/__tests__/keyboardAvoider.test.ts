/**
 * The keyboard covered the input on Android.
 *
 * Four screens each carried this line:
 *
 *     behavior={Platform.OS === 'ios' ? 'padding' : undefined}
 *
 * On Android an `undefined` behavior makes `KeyboardAvoidingView` a plain View
 * that does nothing at all. That used to be fine: Android resized the window
 * itself (`adjustResize`) and the layout moved for free.
 *
 * It stopped being fine at Expo SDK 53, where Android became edge-to-edge —
 * and SDK 54, which this app is on, does not let you opt out. Under
 * edge-to-edge the app draws behind the system bars, the window is NOT resized
 * when the keyboard opens, and the keyboard simply covers whatever was at the
 * bottom: the helpdesk composer, the login button, the order ticket's fields.
 *
 * These are source-level guards. The behaviour itself needs a device, but the
 * two things that made it wrong — the platform branch and four copies of it —
 * are exactly what a test can hold still.
 */
import fs from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(SRC, p), 'utf8');

/**
 * Source with comments stripped.
 *
 * Several of these files quote the broken line as an example of what was
 * wrong. A guard that cannot tell a warning from the thing it warns about is
 * a guard that fires on its own documentation.
 */
const code = (src: string): string =>
  src
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
    })
    .join('\n');

/** The screens that put something interactive at the bottom. */
const INPUT_SCREENS = [
  // The Helpdesk's chat moved into its Chat tab, and New Ticket has a form.
  'components/helpdesk/HelpdeskChatView.tsx',
  'components/helpdesk/NewTicketView.tsx',
  // Leave Feedback: subject, message and Send at the foot of a long form.
  'screens/feedback/FeedbackScreen.tsx',
  // Reports: the export date fields sit above the export buttons.
  'screens/reports/ReportsScreen.tsx',
  // Every signed-out screen (sign in, sign up, the resets) sits in AuthShell.
  'components/auth/AuthFields.tsx',
  'screens/trade/OrderTicketScreen.tsx',
  'screens/brokers/ConnectBrokerScreen.tsx',
  // Search at the top, a pinned bar at the bottom: without the avoider the
  // keyboard covers the last results and they cannot be scrolled into view.
  'screens/brokers/BrokerCatalogueScreen.tsx',
  // The wallet hub: the deposit and withdraw wizards, the add-method and
  // Main Wallet forms and the history filters all render inside its scroll.
  'screens/funds/FundsScreen.tsx',
];

/** Every .ts/.tsx under src, for the "nobody reintroduced it" sweep. */
function allFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') continue;
        walk(full);
      } else if (/\.tsx?$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  walk(SRC);
  return out;
}

describe('the shared keyboard avoider', () => {
  it('uses padding on BOTH platforms, not only iOS', () => {
    const src = read('components/common/KeyboardAvoider.tsx');
    expect(src).toContain('behavior="padding"');
    // The branch is the bug. This file quotes it in its doc comment on
    // purpose, so only the CODE is checked — comments are stripped first.
    expect(code(src)).not.toMatch(/behavior=\{Platform\.OS/);
  });

  it('does not guess a header height', () => {
    // The screens passed `keyboardVerticalOffset={90}` — a guess at a header
    // that on iOS lifted the content ninety points too far. Every screen
    // renders its header OUTSIDE this view, so the component's own frame
    // measurement is already right.
    const src = read('components/common/KeyboardAvoider.tsx');
    expect(src).toContain('offset = 0');
    expect(src).not.toContain('keyboardVerticalOffset={90}');
  });

  it('explains why, since the reason is a platform change and not obvious', () => {
    const src = read('components/common/KeyboardAvoider.tsx');
    expect(src).toMatch(/edge-to-edge/i);
    expect(src).toMatch(/adjustResize/);
  });
});

describe('regression guards', () => {
  it('every screen with a bottom input uses the shared avoider', () => {
    for (const f of INPUT_SCREENS) {
      const src = read(f);
      expect({ file: f, uses: src.includes('<KeyboardAvoider') }).toEqual({ file: f, uses: true });
    }
  });

  it('nothing reaches for KeyboardAvoidingView directly any more', () => {
    // One copy means one place to fix. There were four, and all four were
    // wrong in the same way.
    const offenders = allFiles().filter((f) => {
      if (f.endsWith('KeyboardAvoider.tsx')) return false;
      return fs.readFileSync(f, 'utf8').includes('KeyboardAvoidingView');
    });
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('no file carries the broken platform branch', () => {
    const broken = /behavior=\{Platform\.OS === 'ios' \? 'padding' : undefined\}/;
    const offenders = allFiles()
      .filter((f) => broken.test(code(fs.readFileSync(f, 'utf8'))));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});

describe('the helpdesk composer', () => {
  const src = read('components/helpdesk/HelpdeskChatView.tsx');

  it('clears the gesture bar when the keyboard is down', () => {
    // `Screen` applies the TOP inset only, so without this the send button
    // sits half on the navigation pill.
    expect(src).toContain('insets.bottom + spacing.sm');
  });

  it('drops that inset while the keyboard is up', () => {
    // The keyboard IS the bottom of the screen then; keeping the inset would
    // leave a band of empty surface floating above it.
    expect(src).toContain('keyboard.visible ? spacing.sm : insets.bottom + spacing.sm');
  });
});

describe('useKeyboard', () => {
  const src = read('hooks/useKeyboard.ts');

  it('listens to the early events on iOS so the layout animates with them', () => {
    expect(src).toContain("'keyboardWillShow'");
    expect(src).toContain("'keyboardWillHide'");
  });

  it('uses the only events Android emits', () => {
    expect(src).toContain("'keyboardDidShow'");
    expect(src).toContain("'keyboardDidHide'");
  });

  it('removes its listeners', () => {
    // A screen the user opens and closes repeatedly would otherwise stack a
    // listener per visit and set state on unmounted components.
    expect(src).toContain('show.remove()');
    expect(src).toContain('hide.remove()');
  });
});
