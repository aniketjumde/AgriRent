import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadRazorpayCheckout } from '../src/lib/razorpayCheckout.js';

function installBrowserStub() {
  const scripts = [];
  const listeners = new Map();
  const browserDocument = {
    createElement: tagName => ({ tagName, remove() { this.removed = true; } }),
    head: { appendChild: script => { scripts.push(script); return script; } },
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
    dispatch: (name, event) => listeners.get(name)?.(event),
  };
  globalThis.window = {
    Razorpay: undefined,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  globalThis.document = browserDocument;
  return { scripts, browserDocument };
}

function removeBrowserStub() {
  delete globalThis.window;
  delete globalThis.document;
}

const withoutConsoleError = callback => async () => {
  const originalConsoleError = console.error;
  console.error = () => {};
  try { await callback(); }
  finally { console.error = originalConsoleError; }
};

test('waits for the SDK load event and shares one in-flight request', async () => {
  const { scripts } = installBrowserStub();
  try {
    const loading = loadRazorpayCheckout();
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].src, 'https://checkout.razorpay.com/v1/checkout.js');
    assert.equal(scripts[0].async, true);
    assert.strictEqual(loadRazorpayCheckout(), loading);

    let resolved = false;
    loading.then(() => { resolved = true; });
    await Promise.resolve();
    assert.equal(resolved, false, 'must wait until the external SDK fires load');

    const Razorpay = function Razorpay() {};
    window.Razorpay = Razorpay;
    scripts[0].onload();
    assert.strictEqual(await loading, Razorpay);
  } finally {
    removeBrowserStub();
  }
});

test('removes a failed script and permits a clean retry', withoutConsoleError(async () => {
  const { scripts } = installBrowserStub();
  try {
    const failedLoad = loadRazorpayCheckout();
    scripts[0].onerror();
    await assert.rejects(failedLoad, /No payment was started/);
    assert.equal(scripts[0].removed, true);

    const retry = loadRazorpayCheckout();
    assert.equal(scripts.length, 2);
    const Razorpay = function Razorpay() {};
    window.Razorpay = Razorpay;
    scripts[1].onload();
    assert.strictEqual(await retry, Razorpay);
  } finally {
    removeBrowserStub();
  }
}));

test('rejects a loaded script that did not expose Razorpay, then retries', withoutConsoleError(async () => {
  const { scripts } = installBrowserStub();
  try {
    const failedLoad = loadRazorpayCheckout();
    scripts[0].onload();
    await assert.rejects(failedLoad, /No payment was started/);
    assert.equal(scripts[0].removed, true);

    const retry = loadRazorpayCheckout();
    const Razorpay = function Razorpay() {};
    window.Razorpay = Razorpay;
    scripts[1].onload();
    assert.strictEqual(await retry, Razorpay);
  } finally {
    removeBrowserStub();
  }
}));

test('reports CSP blocking with a safe, retryable failure', withoutConsoleError(async () => {
  const { scripts, browserDocument } = installBrowserStub();
  try {
    const failedLoad = loadRazorpayCheckout();
    browserDocument.dispatch('securitypolicyviolation', {
      blockedURI: 'https://checkout.razorpay.com/v1/checkout.js',
    });
    scripts[0].onerror();
    await assert.rejects(failedLoad, /Content Security Policy.*No payment was started/);
  } finally {
    removeBrowserStub();
  }
}));
