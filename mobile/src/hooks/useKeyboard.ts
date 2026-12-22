import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

export interface KeyboardState {
  visible: boolean;
  /** Height of the keyboard in dp, 0 when closed. */
  height: number;
}

/**
 * Whether the soft keyboard is up, and how tall it is.
 *
 * `Will*` on iOS so a layout change starts with the animation rather than
 * after it; iOS has no `Did` event early enough to look smooth. Android only
 * emits `Did`, and emits it for the software keyboard only — a hardware one
 * never fires, which is correct: nothing is covering the screen.
 */
export const useKeyboard = (): KeyboardState => {
  const [state, setState] = useState<KeyboardState>({ visible: false, height: 0 });

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const show = Keyboard.addListener(showEvent, (e) => {
      setState({ visible: true, height: e.endCoordinates?.height ?? 0 });
    });
    const hide = Keyboard.addListener(hideEvent, () => {
      setState({ visible: false, height: 0 });
    });

    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return state;
};
