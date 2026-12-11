import test from 'node:test';
import assert from 'node:assert/strict';
import { renderOrderEmail, type OrderEmailSnapshot } from '../src/lib/order-email-template';

const order: OrderEmailSnapshot = {
  number: 'GX-2026-000042',
  firstName: 'Ѓорѓи',
  items: [
    {
      name: 'Приврзок со име',
      variantName: 'Портокалова',
      quantity: 2,
      subtotal: 1000,
      selections: [{ optionName: 'Име', value: 'Ѓорѓи' }],
    },
    { name: 'Мало мече', quantity: 1, subtotal: 0, rewardGift: true },
  ],
  subtotal: 1000,
  rewardDiscount: 100,
  shipping: 150,
  total: 1050,
  paid: false,
  paymentMethod: 'CASH_ON_DELIVERY',
  pickup: false,
};

test('confirmation and shipping are Macedonian multipart messages with the actual order totals', () => {
  const confirmed = renderOrderEmail(order, 'CONFIRMED');
  assert.equal(confirmed.subject, 'Потврдена нарачка GX-2026-000042 | GrandXStudio');
  assert.match(confirmed.text, /Здраво Ѓорѓи,/);
  assert.match(confirmed.text, /2 × Приврзок со име · Портокалова — 1\.000 ден\./);
  assert.match(confirmed.text, /Име: Ѓорѓи/);
  assert.match(confirmed.text, /Подарок со поени/);
  assert.match(confirmed.text, /Попуст со поени: −100 ден\./);
  assert.match(confirmed.text, /Достава: 150 ден\./);
  assert.match(confirmed.text, /Вкупно: 1\.050 ден\./);
  assert.match(confirmed.text, /За плаќање при преземање: 1\.050 ден\./);
  assert.match(confirmed.html, /<html lang="mk">/);
  assert.match(confirmed.html, /#FE7F2D/);
  assert.ok(!confirmed.html.includes('<img'));
  assert.match(confirmed.text, /Ќе добиеш нова е-порака кога нарачката ќе биде испратена/);

  const shipped = renderOrderEmail(order, 'SHIPPED');
  assert.equal(shipped.subject, 'Испратена нарачка GX-2026-000042 | GrandXStudio');
  assert.match(shipped.text, /Твојата нарачка е испратена\./);
  assert.ok(!shipped.text.includes('Ќе добиеш нова е-порака'));
  assert.ok(!shipped.text.includes('денови'));
  assert.ok(!shipped.html.includes('order-confirmation'));
});

test('paid, pickup and other methods do not falsely instruct customers to pay cash on delivery', () => {
  const pickup = renderOrderEmail({ ...order, pickup: true, shipping: 0, total: 900 }, 'CONFIRMED');
  assert.match(pickup.text, /Ќе те контактираме за преземањето/);
  assert.match(pickup.text, /Лично преземање: 0 ден\./);
  assert.ok(!pickup.text.includes('Достава:'));
  assert.ok(!pickup.text.includes('кога нарачката ќе биде испратена'));

  const paid = renderOrderEmail({ ...order, paid: true }, 'SHIPPED');
  assert.match(paid.text, /Плаќањето е евидентирано/);
  assert.ok(!paid.text.includes('За плаќање при преземање'));
  for (const paymentMethod of ['CASH', 'BANK_TRANSFER', 'CARD_EXTERNAL', 'OTHER', 'UNKNOWN']) {
    const result = renderOrderEmail({ ...order, paymentMethod }, 'CONFIRMED');
    assert.match(result.text, /Плаќањето сè уште не е евидентирано/);
    assert.ok(!result.text.includes('За плаќање при преземање'));
    assert.ok(!result.text.includes(paymentMethod));
  }
  const free = renderOrderEmail({ ...order, total: 0 }, 'CONFIRMED');
  assert.match(free.text, /Нема износ за плаќање/);
  assert.ok(!free.text.includes('За плаќање при преземање'));
});

test('customer text is escaped in HTML, header control characters are removed, and private extras are omitted', () => {
  const unsafe = {
    ...order,
    number: 'GX-42\r\nBcc: victim@example.test',
    firstName: '<img src=x onerror="alert(1)">',
    items: [
      {
        name: '<script>alert("x")</script>',
        variantName: '<a href="https://evil.example">red</a>',
        quantity: 1,
        subtotal: 1000,
        selections: [{ optionName: 'Name <b>', value: '<svg onload="alert(1)"> & \'text\'' }],
      },
    ],
    internalNotes: 'PRIVATE_STUDIO_NOTE',
    email: 'private-customer@example.test',
    street: 'PRIVATE_STREET',
    accessTokenHash: 'PRIVATE_RECEIPT_TOKEN',
  };
  const result = renderOrderEmail(unsafe, 'CONFIRMED');
  assert.ok(!/[\r\n]/.test(result.subject));
  assert.match(result.html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(result.html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(result.html, /&lt;svg onload=&quot;alert\(1\)&quot;&gt; &amp; &#39;text&#39;/);
  for (const marker of ['<img', '<script', '<svg', 'PRIVATE_', 'private-customer@example.test']) {
    assert.ok(!result.html.includes(marker), marker);
  }
  assert.ok(!result.text.includes('PRIVATE_'));
  assert.ok(!result.text.includes('private-customer@example.test'));
  const anonymous = renderOrderEmail({ ...order, firstName: 'Walk-in customer' }, 'CONFIRMED');
  assert.match(anonymous.text, /\nЗдраво,\n/);
  assert.ok(!anonymous.text.includes('Walk-in customer'));
});
