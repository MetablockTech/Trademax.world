/**
 * The page the Razorpay checkout runs in — the same checkout.js and options
 * the web page opens (Wallet.jsx submitRazorpay).
 *
 * It talks back through `postMessage`: the handler's three values on success,
 * a dismissal, or an error loading Checkout itself. It never decides that
 * money arrived — that is the server's job, when the caller posts the
 * signature to /wallet/razorpay/verify.
 *
 * A declined card or a timed-out UPI request is NOT reported: like the web,
 * no `payment.failed` handler is registered, so Razorpay's own modal offers
 * the retry. Closing on it opened a fresh order — and a fresh PENDING
 * deposit on the server — for every attempt.
 */
export interface CheckoutParams {
  /** The PUBLIC key id the server returned with the order. */
  keyId: string;
  orderId: string;
  /** Major units — rupees, not paise; converted below exactly as the web does. */
  amount: number;
  currency: string;
  description: string;
}

/** JSON that is safe inside a <script> block: no "</script>" can close it early. */
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

export const checkoutHtml = (p: CheckoutParams): string => {
  const options = {
    key: p.keyId,
    order_id: p.orderId,
    amount: Math.round(Number(p.amount) * 100),
    currency: p.currency,
    name: 'Trading Platform',
    description: p.description,
    // Lets Checkout hand UPI to an installed app from inside a WebView.
    webview_intent: true,
  };
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#fff;font-family:sans-serif}#s{padding:24px;color:#555;font-size:14px}</style></head>
<body><div id="s">Opening Razorpay…</div><script>
var send=function(m){window.ReactNativeWebView.postMessage(JSON.stringify(m));};
var opts=${scriptJson(options)};
opts.handler=function(r){send({type:'success',orderId:r.razorpay_order_id,paymentId:r.razorpay_payment_id,signature:r.razorpay_signature});};
opts.modal={ondismiss:function(){send({type:'dismiss'});}};
var s=document.createElement('script');
s.src='https://checkout.razorpay.com/v1/checkout.js';
s.onload=function(){try{new Razorpay(opts).open();}catch(e){send({type:'error',message:String((e&&e.message)||e)});}};
s.onerror=function(){send({type:'error',message:'Could not load Razorpay Checkout. Check your connection and try again.'});};
document.head.appendChild(s);
</script></body></html>`;
};
