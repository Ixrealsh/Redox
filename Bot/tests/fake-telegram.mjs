const original = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.telegram.org/')) return original(url, options);
  if (String(url).endsWith('/getUpdates')) { await new Promise(r => setTimeout(r, 25000)); return Response.json({ ok: true, result: [] }); }
  return Response.json({ ok: true, result: { url: '' } });
};
