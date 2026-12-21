/* Service worker do Kompres: só recebe arquivos compartilhados com o app instalado
 * (share_target do manifest). Não guarda páginas em cache e não mexe em nenhum outro pedido.
 * Os arquivos ficam num cache local até a página /compartilhar/ entregá-los à ferramenta. */
const SHARE_CACHE = 'kompres-compartilhado';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/compartilhar/') return;
  event.respondWith((async () => {
    let count = 0;
    try {
      const data = await event.request.formData();
      const files = data.getAll('arquivos').filter((item) => typeof item === 'object' && item.size > 0).slice(0, 60);
      await caches.delete(SHARE_CACHE);
      const cache = await caches.open(SHARE_CACHE);
      await Promise.all(files.map((file, i) => cache.put(`/compartilhado/${i}`, new Response(file, {
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-nome': encodeURIComponent(file.name || `arquivo-${i + 1}`) },
      }))));
      count = files.length;
    } catch { /* segue para a página, que avisa que nada chegou */ }
    return Response.redirect(`/compartilhar/?recebidos=${count}`, 303);
  })());
});
