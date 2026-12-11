export type OrderEmailKind = 'CONFIRMED' | 'SHIPPED';

/** The customer-visible order details frozen when the status changes. */
export type OrderEmailSnapshot = {
  number: string;
  firstName: string;
  items: {
    name: string;
    variantName?: string | null;
    quantity: number;
    subtotal: number;
    rewardGift?: boolean;
    selections?: { optionName: string; value: string }[];
  }[];
  subtotal: number;
  rewardDiscount: number;
  shipping: number;
  total: number;
  paid: boolean;
  paymentMethod: string;
  pickup: boolean;
};

const singleLine = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
const escapeHtml = (value: string) =>
  singleLine(value).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
const mkd = (amount: number) =>
  new Intl.NumberFormat('mk-MK', { maximumFractionDigits: 0 }).format(amount) + ' ден.';

function paymentText(order: OrderEmailSnapshot) {
  if (order.paid) return 'Плаќањето е евидентирано. Ти благодариме!';
  if (order.total === 0) return 'Нема износ за плаќање.';
  if (order.paymentMethod === 'CASH_ON_DELIVERY')
    return `За плаќање при преземање: ${mkd(order.total)}`;
  const method: Record<string, string> = {
    CASH: 'Начин на плаќање: готовина.',
    BANK_TRANSFER: 'Начин на плаќање: банкарски трансфер.',
    CARD_EXTERNAL: 'Начин на плаќање: картичка надвор од веб-страницата.',
    OTHER: 'Начин на плаќање: според договор со студиото.',
  };
  return `${method[order.paymentMethod] || method.OTHER} Плаќањето сè уште не е евидентирано.`;
}

export function renderOrderEmail(order: OrderEmailSnapshot, kind: OrderEmailKind) {
  const number = singleLine(order.number);
  const title = kind === 'CONFIRMED' ? 'Нарачката е потврдена.' : 'Нарачката е испратена.';
  const intro =
    kind === 'CONFIRMED'
      ? 'Ја потврдивме твојата нарачка и започнуваме со нејзината подготовка.'
      : 'Твојата нарачка е испратена. Ти благодариме што избра GrandXStudio!';
  const next =
    kind === 'CONFIRMED'
      ? order.pickup
        ? 'Ќе те контактираме за преземањето.'
        : 'Ќе добиеш нова е-порака кога нарачката ќе биде испратена.'
      : '';
  const firstName = singleLine(order.firstName);
  // Walk-in orders may deliberately have no customer name.
  const greeting =
    firstName && firstName !== 'Walk-in customer' ? `Здраво ${firstName},` : 'Здраво,';
  const payment = paymentText(order);
  const subject = `${kind === 'CONFIRMED' ? 'Потврдена нарачка' : 'Испратена нарачка'} ${number} | GrandXStudio`;
  const totals = [
    ['Производи', mkd(order.subtotal)],
    ...(order.rewardDiscount > 0 ? [['Попуст со поени', '−' + mkd(order.rewardDiscount)]] : []),
    [order.pickup ? 'Лично преземање' : 'Достава', mkd(order.shipping)],
    ['Вкупно', mkd(order.total)],
  ];
  const contact = 'Имаш прашање? Одговори на оваа е-порака или посети ја страницата за контакт.';
  const text = [
    'GrandXStudio',
    title,
    `Нарачка ${number}`,
    '',
    greeting,
    intro,
    ...(next ? [next] : []),
    '',
    'Твојата нарачка',
    ...order.items.flatMap((item) => [
      `${item.quantity} × ${singleLine(item.name)}${item.variantName ? ' · ' + singleLine(item.variantName) : ''} — ${mkd(item.subtotal)}`,
      ...(item.rewardGift ? ['  Подарок со поени'] : []),
      ...(item.selections || []).map(
        (selection) => `  ${singleLine(selection.optionName)}: ${singleLine(selection.value)}`,
      ),
    ]),
    '',
    ...totals.map(([label, value]) => `${label}: ${value}`),
    '',
    payment,
    '',
    contact,
    'https://grandxstudio3d.com/contact',
    '',
    'GrandXStudio · Мали детали. Голема разлика.',
  ].join('\n');
  const itemRows = order.items
    .map(
      (item) => `<tr>
        <td style="padding:16px 0;border-bottom:1px solid #eeeeea;vertical-align:top;overflow-wrap:anywhere;word-break:break-word;">
          <strong>${escapeHtml(item.name)}</strong>
          ${item.variantName ? `<div style="margin-top:4px;color:#61615c;">${escapeHtml(item.variantName)}</div>` : ''}
          <div style="margin-top:4px;color:#61615c;">Количина: ${item.quantity}</div>
          ${item.rewardGift ? '<div style="margin-top:4px;color:#61615c;">Подарок со поени</div>' : ''}
          ${(item.selections || [])
            .map(
              (selection) =>
                `<div style="margin-top:4px;color:#61615c;">${escapeHtml(selection.optionName)}: ${escapeHtml(selection.value)}</div>`,
            )
            .join('')}
        </td>
        <td style="padding:16px 0 16px 12px;border-bottom:1px solid #eeeeea;text-align:right;vertical-align:top;white-space:nowrap;">${mkd(item.subtotal)}</td>
      </tr>`,
    )
    .join('');
  const totalRows = totals
    .map(
      ([label, value], index) =>
        `<tr${index === totals.length - 1 ? ' style="font-size:20px;font-weight:bold;"' : ''}><td style="padding:8px 0;">${label}</td><td style="padding:8px 0 8px 12px;text-align:right;white-space:nowrap;">${value}</td></tr>`,
    )
    .join('');
  const html = `<!doctype html>
<html lang="mk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f5f1;color:#242421;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">${escapeHtml(title)} Нарачка ${escapeHtml(number)}.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f1;"><tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;border-top:6px solid #FE7F2D;"><tr><td style="padding:32px 24px;">
      <div style="font-size:22px;font-weight:bold;letter-spacing:-0.5px;">Grand<span style="color:#FE7F2D;">X</span>Studio</div>
      <p style="margin:28px 0 8px;color:#68685e;font-size:13px;">НАРАЧКА ${escapeHtml(number)}</p>
      <h1 style="margin:0 0 24px;font-size:30px;line-height:1.2;letter-spacing:-0.6px;">${title}</h1>
      <p style="margin:0 0 12px;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 12px;">${intro}</p>
      ${next ? `<p style="margin:0 0 12px;">${next}</p>` : ''}
      <h2 style="margin:28px 0 0;font-size:18px;">Твојата нарачка</h2>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed;font-size:14px;line-height:1.5;"><colgroup><col style="width:68%;"><col style="width:32%;"></colgroup>${itemRows}</table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;margin-top:16px;font-size:14px;">${totalRows}</table>
      <p style="margin:24px 0;padding:16px;background:#fff2e8;border-left:3px solid #FE7F2D;border-radius:4px;">${payment}</p>
      <p style="margin:0 0 10px;">${contact}</p>
      <p style="margin:0;"><a href="https://grandxstudio3d.com/contact" style="color:#242421;text-decoration:underline;font-weight:bold;">Контактирај нè</a></p>
    </td></tr></table>
    <p style="margin:18px 0 0;color:#68685e;font-size:12px;">GrandXStudio · Мали детали. Голема разлика.</p>
  </td></tr></table>
</body></html>`;
  return { subject, text, html };
}
