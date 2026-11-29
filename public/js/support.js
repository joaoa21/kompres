/* "Apoiar": gera o Pix (BR Code do Banco Central) no navegador, sem servidor.
 * O QR Code usa a biblioteca qrcode-generator, baixada só quando a janela abre.
 * Também mostra, uma vez por visita, um aviso discreto depois do primeiro download. */
(() => {
  if (window.kompresSupport) return; // os cliques são ouvidos no document: liga uma vez só
  window.kompresSupport = true;
  const QR_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
  const TOAST_KEY = 'kompres-apoio-aviso';
  let amount = null, qrLoading = null;

  // ── BR Code (Pix estático): campos TLV + CRC16-CCITT ──
  const field = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;
  const plain = (text, max) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, max).toUpperCase();
  function crc16(payload) {
    let crc = 0xffff;
    for (let i = 0; i < payload.length; i++) {
      crc ^= payload.charCodeAt(i) << 8;
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }
  function pixCode({ key, name, city, value }) {
    const body = field('00', '01')
      + field('26', field('00', 'br.gov.bcb.pix') + field('01', key))
      + field('52', '0000') + field('53', '986')
      + (value ? field('54', value.toFixed(2)) : '')
      + field('58', 'BR') + field('59', plain(name, 25) || 'KOMPRES') + field('60', plain(city, 15) || 'BRASIL')
      + field('62', field('05', '***'))
      + '6304';
    return body + crc16(body);
  }

  function loadQr() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    qrLoading ??= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = QR_SRC;
      script.onload = () => (window.qrcode ? resolve(window.qrcode) : reject(new Error('QR indisponível')));
      script.onerror = () => { qrLoading = null; script.remove(); reject(new Error('QR indisponível')); };
      document.head.append(script);
    });
    return qrLoading;
  }

  const dialog = () => document.getElementById('support-dialog');
  const currentCode = () => {
    const d = dialog();
    return pixCode({ key: d.dataset.pixKey, name: d.dataset.pixName, city: d.dataset.pixCity, value: amount });
  };

  async function render() {
    const d = dialog(); if (!d) return;
    d.querySelector('.support-total').textContent = amount ? `Pix de R$ ${amount.toLocaleString('pt-BR', { minimumFractionDigits: amount % 1 ? 2 : 0 })}` : 'Pix com valor à sua escolha';
    d.querySelector('.support-status').textContent = '';
    const box = d.querySelector('.support-qr');
    try {
      const qrcode = await loadQr();
      const qr = qrcode(0, 'M');
      qr.addData(currentCode());
      qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch {
      box.innerHTML = '<span>Não foi possível gerar o QR Code. Use o botão de copiar.</span>';
    }
  }

  function selectAmount(button) {
    const d = dialog();
    d.querySelectorAll('.support-amount').forEach((b) => { b.classList.toggle('active', b === button); b.setAttribute('aria-pressed', String(b === button)); });
    const custom = button.dataset.amount === 'custom';
    d.querySelector('.support-custom').hidden = !custom;
    if (custom) {
      const input = d.querySelector('#support-custom-value');
      amount = Number(input.value) > 0 ? Math.min(9999, Math.round(Number(input.value) * 100) / 100) : null;
      input.focus();
    } else amount = Number(button.dataset.amount);
    render();
  }

  function open() {
    const d = dialog(); if (!d) return;
    hideToast();
    if (!d.open) d.showModal();
    selectAmount(d.querySelector('.support-amount.active') || d.querySelector('.support-amount'));
  }

  async function copy() {
    const d = dialog(), status = d.querySelector('.support-status');
    const code = currentCode();
    let ok = false;
    try { await navigator.clipboard.writeText(code); ok = true; } catch {}
    status.textContent = ok ? 'Código copiado. Cole no app do banco, em Pix copia e cola. Obrigado!' : 'Não foi possível copiar. Use o QR Code.';
  }

  // ── Aviso depois do download: uma vez por visita, sem cobrir o aviso de cookies ──
  function hideToast() { document.querySelector('.support-toast')?.remove(); }
  function showToast() {
    // Só marca como mostrado quando aparece de fato: com o aviso de cookies na tela, tenta no próximo download.
    if (!dialog() || document.querySelector('.support-toast') || document.getElementById('cookie-banner')?.offsetParent) return;
    try { if (sessionStorage.getItem(TOAST_KEY)) return; sessionStorage.setItem(TOAST_KEY, '1'); } catch { return; }
    const toast = document.createElement('div');
    toast.className = 'support-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('data-ah-label', 'Aviso Apoiar');
    toast.innerHTML = '<p>Deu certo? O Kompres é grátis e feito por uma pessoa só.</p>'
      + '<button type="button" class="support-toast-open" data-support-open data-ah-label="Apoiar: aviso">Apoiar com Pix</button>'
      + '<button type="button" class="support-toast-close" aria-label="Fechar aviso" data-ah-label="Apoiar: fechar aviso">×</button>';
    document.body.append(toast);
    setTimeout(hideToast, 12000);
  }

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-support-open]')) { event.preventDefault(); open(); return; }
    if (target.closest('[data-support-close]')) { dialog()?.close(); return; }
    if (target.closest('.support-toast-close')) { hideToast(); return; }
    if (target.closest('[data-support-copy]')) { copy(); return; }
    const amountBtn = target.closest('.support-amount');
    if (amountBtn) { selectAmount(amountBtn); return; }
    if (target === dialog()) { dialog().close(); return; } // clique fora do cartão fecha
    // Downloads criam um link com download e clicam nele (inclusive pelos scripts).
    if (target.closest('a[download]')) setTimeout(showToast, 1500);
  });
  document.addEventListener('input', (event) => {
    if (event.target.id !== 'support-custom-value') return;
    const value = Number(event.target.value);
    amount = value > 0 ? Math.min(9999, Math.round(value * 100) / 100) : null;
    render();
  });

  window.kompresPix = pixCode; // usado nos testes
})();
