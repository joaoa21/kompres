/**
 * Doação por Pix ("Apoiar" no cabeçalho e aviso depois do download).
 * O QR Code e o "copia e cola" são gerados no navegador (public/js/support.js), sem servidor.
 * Use uma chave aleatória: CPF, telefone e e-mail ficam visíveis no código para quem paga.
 * Com a chave vazia, o botão e o aviso não aparecem.
 */
export const apoio = {
  /** Chave Pix (de preferência aleatória). */
  pixKey: 'f85f2d42-d030-403e-8c66-b0cc00873222',
  /** Nome do recebedor, como aparece no app do banco (até 25 letras, sem acento). */
  name: 'João Alberto',
  /** Cidade do recebedor (até 15 letras, sem acento). */
  city: 'Recife',
  /** Valores prontos, em reais; o do meio fica em destaque. */
  amounts: [2, 5, 10, 20],
  highlighted: 10,
};

export const apoioAtivo = apoio.pixKey.trim() !== '';
