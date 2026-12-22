import React, { memo, useMemo } from 'react';
import { Linking, Modal, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { AppText } from '@/components/common/Text';
import { spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { checkoutHtml, type CheckoutParams } from '@/utils/razorpay';

import { CloseGlyph } from './FundsIcons';

/**
 * Razorpay's hosted Checkout, in a WebView — the page utils/razorpay builds,
 * which is the same checkout.js and options the web opens.
 *
 * Links a UPI app answers (upi://, intent://, a bank's app) are handed to the
 * phone rather than loaded in the frame.
 */
export interface RazorpaySuccess {
  orderId: string;
  paymentId: string;
  signature: string;
}

export interface RazorpayCheckoutProps extends CheckoutParams {
  onSuccess: (r: RazorpaySuccess) => void;
  onDismiss: () => void;
  onFailure: (message: string) => void;
}

export const RazorpayCheckout = memo(function RazorpayCheckout(props: RazorpayCheckoutProps) {
  const { colors } = useTheme();
  const { keyId, orderId, amount, currency, description, onSuccess, onDismiss, onFailure } = props;
  const html = useMemo(
    () => checkoutHtml({ keyId, orderId, amount, currency, description }),
    [amount, currency, description, keyId, orderId],
  );

  const onMessage = (event: WebViewMessageEvent): void => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(event.nativeEvent.data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === 'success') {
      onSuccess({ orderId: String(msg.orderId ?? ''), paymentId: String(msg.paymentId ?? ''), signature: String(msg.signature ?? '') });
    } else if (msg.type === 'dismiss') {
      onDismiss();
    } else {
      onFailure(String(msg.message ?? 'Payment failed'));
    }
  };

  return (
    <Modal visible animationType="slide" onRequestClose={onDismiss}>
      <SafeAreaView style={[styles.flex, { backgroundColor: colors.bg }]} edges={['top', 'bottom']}>
        <View style={[styles.bar, { borderBottomColor: colors.border }]}>
          <AppText variant="heading" style={styles.flex}>
            Pay with Razorpay
          </AppText>
          <Pressable onPress={onDismiss} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <CloseGlyph color={colors.text} size={20} />
          </Pressable>
        </View>
        <WebView
          source={{ html }}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          setSupportMultipleWindows={false}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={(req) => {
            if (/^(https?:|about:|data:)/i.test(req.url)) return true;
            void Linking.openURL(req.url).catch(() => onFailure('That payment app is not installed on this phone.'));
            return false;
          }}
          style={styles.flex}
        />
      </SafeAreaView>
    </Modal>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
