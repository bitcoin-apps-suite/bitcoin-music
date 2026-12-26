// Loads the shared bWalletX connector, or this site's own copy if that one doesn't load, so Connect never disappears.
(() => {
  if (window.bWalletXConnect) return;
  const add = (src, integrity, next) => {
    const s = document.createElement('script');
    s.src = src; s.crossOrigin = 'anonymous';
    if (integrity) s.integrity = integrity;
    s.onerror = next || null;
    document.head.appendChild(s);
  };
  add('https://connect.bwalletx.com/v0.9/connect.js', '', () => add('/vendor/bwalletx-connect/bwalletx-connect-0.9.6.global.js', 'sha384-JrKn6rkN1OZdks1REhAFsoneBi8zSLiwgQm3P+s6CSuhhu5HPenFkKMbSnUS8FPU'));
})();
