// Apply the saved theme before first paint (no flash). External file so a strict CSP can block inline scripts.
try {
  var t = localStorage.getItem('fm-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  if (t === 'dark') document.documentElement.classList.add('dark');
} catch (e) {}
