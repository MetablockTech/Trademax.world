import React, { memo, type ReactNode } from 'react';
import { KeyboardAvoidingView, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

interface Props {
  children: ReactNode;
  /**
   * Extra distance between the keyboard and the content, on top of what this
   * component measures. Leave it alone unless something sits BELOW this view
   * (a tab bar, say) that the keyboard also covers.
   */
  offset?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Keeps whatever is at the bottom of a screen above the keyboard.
 *
 * Four screens each carried this line:
 *
 *     behavior={Platform.OS === 'ios' ? 'padding' : undefined}
 *
 * which on ANDROID makes `KeyboardAvoidingView` a plain View that does
 * nothing. That used to be right: Android resized the window itself
 * (`adjustResize`) and the layout moved for free.
 *
 * It stopped being right at Expo SDK 53, where Android is edge-to-edge and
 * cannot be opted out of in 54. Under edge-to-edge the app draws behind the
 * system bars, the window is NOT resized when the keyboard opens, and the
 * keyboard simply covers whatever was at the bottom — a chat composer, a
 * submit button, an order ticket's volume field.
 *
 * So the behaviour is `padding` on both platforms now: it measures this view's
 * own frame against the keyboard and pads the difference, which does not
 * depend on the window resizing at all.
 *
 * No `keyboardVerticalOffset` by default. Every screen here renders its header
 * OUTSIDE this view, so its frame already starts below the header and the
 * component's own measurement is correct. The hardcoded `90` these screens
 * passed was a guess at a header height, and on iOS it lifted the content
 * ninety points too far.
 */
export const KeyboardAvoider = memo(function KeyboardAvoider({
  children,
  offset = 0,
  style,
}: Props) {
  return (
    <KeyboardAvoidingView
      style={[styles.flex, style]}
      // The same on both platforms now, which is the whole point. 'height'
      // also works on Android, but it animates a resize of the entire subtree,
      // so a long message list visibly re-lays-out every time the composer
      // grows by a line.
      behavior="padding"
      keyboardVerticalOffset={offset}
    >
      {children}
    </KeyboardAvoidingView>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
});
