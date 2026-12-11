const CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';
const CHECKOUT_LOAD_TIMEOUT_MS = 20_000;

let checkoutLoadPromise = null;

/**
 * Load the official Razorpay Checkout SDK on demand and wait until its global
 * constructor is available. A failed load is removed so the user can retry.
 */
export function loadRazorpayCheckout() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout is available only in a browser. No payment was started.'));
  }

  if (typeof window.Razorpay === 'function') {
    return Promise.resolve(window.Razorpay);
  }

  if (checkoutLoadPromise) return checkoutLoadPromise;

  const pendingLoad = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;
    let blockedByPolicy = false;
    let timeoutId;

    const onSecurityPolicyViolation = (event) => {
      if (String(event.blockedURI || '').includes('checkout.razorpay.com')) {
        blockedByPolicy = true;
      }
    };
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      document.removeEventListener?.('securitypolicyviolation', onSecurityPolicyViolation);
      script.onload = null;
      script.onerror = null;
    };
    const fail = (reason) => {
      if (settled) return;
      settled = true;
      cleanup();
      script.remove?.();
      const message = blockedByPolicy
        ? 'Your browser security policy blocked Razorpay Checkout. Allow checkout.razorpay.com in the site Content Security Policy, then retry.'
        : 'Razorpay Checkout could not be loaded. Check your internet connection or browser extensions, then retry.';
      // The URL and failure category are safe diagnostics; no payment credentials are logged.
      console.error('[AgriRent] Razorpay Checkout SDK load failed.', {
        url: CHECKOUT_SCRIPT_URL,
        reason: blockedByPolicy ? 'content-security-policy' : reason,
      });
      reject(new Error(`${message} No payment was started.`));
    };

    script.id = 'razorpay-checkout-sdk';
    script.src = CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.Razorpay !== 'function') {
        fail('sdk-constructor-unavailable');
        return;
      }
      settled = true;
      cleanup();
      resolve(window.Razorpay);
    };
    script.onerror = () => fail('network-or-script-error');
    document.addEventListener?.('securitypolicyviolation', onSecurityPolicyViolation);
    timeoutId = window.setTimeout(
      () => fail('load-timeout'),
      CHECKOUT_LOAD_TIMEOUT_MS,
    );

    const scriptHost = document.head || document.body;
    if (!scriptHost) {
      fail('document-script-host-unavailable');
      return;
    }

    try {
      scriptHost.appendChild(script);
    } catch {
      fail('script-insertion-failed');
    }
  });

  checkoutLoadPromise = pendingLoad;
  pendingLoad.then(
    () => { if (checkoutLoadPromise === pendingLoad) checkoutLoadPromise = null; },
    () => { if (checkoutLoadPromise === pendingLoad) checkoutLoadPromise = null; },
  );
  return pendingLoad;
}
