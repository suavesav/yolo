(() => {
  if (window.native) return;
  const handler = window.webkit?.messageHandlers?.bridge;
  window.native = (method, params = {}) => {
    if (!handler) return Promise.reject(new Error('no bridge'));
    return handler.postMessage({ method, params });
  };
  window.photoURL = (id, w = 800) => `photo://asset/${encodeURIComponent(id)}?w=${w}`;
  window.YOLO = { shell: true };
})();
