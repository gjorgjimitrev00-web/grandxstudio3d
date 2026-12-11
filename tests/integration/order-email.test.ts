import 'dotenv/config';
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { once } from 'node:events';
import { OrderStatus } from '@prisma/client';
import nodemailer from 'nodemailer';
import { db } from '../../src/lib/db';
import { serializable, updateOrderStatus } from '../../src/lib/checkout';
import { createManualOrder } from '../../src/lib/manual-orders';
import { acceptEventQuote, eventReviewPath } from '../../src/lib/event-orders';
import { shiftDay, studioDay } from '../../src/lib/time';
import {
  deliverOrderEmail,
  dispatchOrderEmails,
  enqueueOrderEmail,
  getOrderEmailConfiguration,
  getOrderEmailState,
  retryOrderEmail,
} from '../../src/lib/order-email';

const database = new URL(process.env.DATABASE_URL || 'http://invalid');
if (
  !['localhost', '127.0.0.1'].includes(database.hostname) ||
  !/test|preview/.test(database.pathname)
)
  throw Error('Order email tests require an isolated local test database.');

// These tests must never send to an external SMTP server, even when the developer
// has real credentials in .env. Explicit test senders only record their payload.
const savedEnv = Object.fromEntries(
  ['SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'SMTP_HOST', 'SMTP_PORT', 'AUTH_SECRET'].map(
    (key) => [key, process.env[key]],
  ),
);
delete process.env.SMTP_USER;
delete process.env.SMTP_PASSWORD;
process.env.SMTP_FROM = 'contact@grandxstudio3d.com';
process.env.SMTP_HOST = 'smtp.hostinger.com';
process.env.SMTP_PORT = '465';
process.env.AUTH_SECRET = 'email-tests-only-secret-that-is-at-least-32-characters';
const tag = 'mail-' + randomUUID();
const email = tag + '@example.test';
const customerIds: string[] = [];
const orderIds: string[] = [];
const shippingIds: string[] = [];
let customerId = '';
let shippingId = '';
let adminId = '';

before(async () => {
  customerId = (
    await db.customer.create({
      data: { firstName: 'Ема', lastName: 'Тест', email, phone: '070000000' },
    })
  ).id;
  customerIds.push(customerId);
  shippingId = (
    await db.shippingMethod.create({
      data: { name: tag, kind: 'STANDARD', country: 'MK', price: 150, enabled: false },
    })
  ).id;
  shippingIds.push(shippingId);
  adminId = (
    await db.user.create({
      data: { name: 'Mail QA', email: 'admin-' + email, role: 'ADMIN', passwordHash: 'unusable' },
    })
  ).id;
});

after(async () => {
  await db.eventOrderRequest.deleteMany({ where: { email } });
  await db.order.deleteMany({ where: { OR: [{ id: { in: orderIds } }, { email }] } });
  await db.customer.deleteMany({ where: { OR: [{ id: { in: customerIds } }, { email }] } });
  await db.shippingMethod.deleteMany({ where: { id: { in: shippingIds } } });
  if (adminId) await db.user.deleteMany({ where: { id: adminId } });
  await db.$disconnect();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function fixture(status: OrderStatus = 'NEW', recipient = email) {
  const order = await db.order.create({
    data: {
      number: 'QA-' + randomUUID().slice(0, 20),
      idempotencyKey: randomUUID(),
      accessTokenHash: 'a'.repeat(64),
      customerId,
      firstName: 'Ема',
      lastName: 'Тест',
      email: recipient,
      phone: '070000000',
      street: 'Приватна адреса 1',
      city: 'Скопје',
      postalCode: '1000',
      status,
      subtotal: 700,
      rewardDiscount: 50,
      shipping: 150,
      total: 800,
      shippingMethodId: shippingId,
      shippingName: 'Достава',
      internalNotes: 'PRIVATE STAFF NOTE MUST NEVER BE EMAILED',
      items: {
        create: {
          name: 'Приврзок со име',
          sku: 'QA',
          quantity: 2,
          unitPrice: 350,
          subtotal: 700,
          selections: { create: { optionName: 'Име', value: 'Ема' } },
        },
      },
      history: { create: { status } },
    },
  });
  orderIds.push(order.id);
  return order;
}

async function notification(orderId: string, kind = 'CONFIRMED') {
  return db.orderEmailNotification.findUniqueOrThrow({
    where: { orderId_kind: { orderId, kind } },
  });
}

test('confirmation and shipping transitions queue once; repeats, notes and historical statuses do not backfill', async () => {
  assert.equal(getOrderEmailConfiguration().configured, false);
  const order = await fixture();
  await Promise.all([
    updateOrderStatus(order.id, 'CONFIRMED', 'first'),
    updateOrderStatus(order.id, 'CONFIRMED', 'second'),
  ]);
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: order.id } }), 1);
  const confirmed = await notification(order.id);
  assert.equal(confirmed.status, 'PENDING');
  assert.equal(confirmed.attempts, 0);
  await updateOrderStatus(order.id, 'CONFIRMED', 'only notes changed');
  await updateOrderStatus(order.id, 'READY', '');
  await updateOrderStatus(order.id, 'SHIPPED', '');
  await updateOrderStatus(order.id, 'SHIPPED', 'tracking notes edited');
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: order.id } }), 2);
  assert.equal((await notification(order.id, 'SHIPPED')).status, 'PENDING');
  const legacy = await fixture('CONFIRMED');
  await updateOrderStatus(legacy.id, 'CONFIRMED', 'Historical order notes');
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: legacy.id } }), 0);
});

test('outbox creation rolls back with its status transaction and rejects invalid transitions', async () => {
  const order = await fixture();
  await assert.rejects(
    () =>
      serializable(async (tx) => {
        await tx.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
        await enqueueOrderEmail(tx, order.id, 'CONFIRMED');
        throw new Error('Deliberate transaction rollback');
      }),
    /Deliberate transaction rollback/,
  );
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, 'NEW');
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: order.id } }), 0);
  await assert.rejects(() => updateOrderStatus(order.id, 'SHIPPED', ''));
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: order.id } }), 0);
});

test('email uses the committed customer/product snapshot and concurrent dispatch sends only once', async () => {
  const order = await fixture();
  await updateOrderStatus(order.id, 'CONFIRMED', 'PRIVATE NOTE');
  const queued = await notification(order.id);
  assert.equal(queued.recipient, email);
  assert.equal(JSON.stringify(queued.snapshot).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(queued.snapshot).includes('Приватна адреса'), false);
  await db.order.update({
    where: { id: order.id },
    data: { firstName: 'Changed', email: 'changed@example.test' },
  });
  await db.orderItem.updateMany({ where: { orderId: order.id }, data: { name: 'Changed item' } });
  let sends = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const active = new Promise<void>((resolve) => {
    started = resolve;
  });
  const sending = deliverOrderEmail(queued.id, async (message) => {
    sends += 1;
    assert.equal(message.to, email);
    assert.match(message.subject, new RegExp(order.number));
    assert.match(message.text, /Ема/);
    assert.match(message.text, /Приврзок со име/);
    assert.doesNotMatch(message.text, /Changed|PRIVATE|Приватна адреса/);
    assert.ok(message.messageId);
    started();
    await gate;
  });
  await active;
  try {
    await deliverOrderEmail(queued.id, async () => {
      sends += 1;
    });
    assert.equal(sends, 1);
    assert.equal((await notification(order.id)).status, 'SENDING');
  } finally {
    release();
  }
  await sending;
  const sent = await notification(order.id);
  assert.equal(sent.status, 'SENT');
  assert.equal(sent.attempts, 1);
  assert.ok(sent.sentAt);
  await deliverOrderEmail(queued.id, async () => {
    sends += 1;
  });
  assert.equal(sends, 1);
  await assert.rejects(() => retryOrderEmail(order.id, 'CONFIRMED', { confirmUnknown: false }));
});

test('definite SMTP rejection is retained without failing the order and a later attempt can succeed', async () => {
  const order = await fixture();
  await updateOrderStatus(order.id, 'CONFIRMED', '');
  const queued = await notification(order.id);
  await deliverOrderEmail(queued.id, async () => {
    throw Object.assign(new Error('Secret provider diagnostics'), {
      code: 'EENVELOPE',
      command: 'RCPT TO',
      responseCode: 451,
    });
  });
  const failed = await notification(order.id);
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.attempts, 1);
  assert.ok(failed.nextAttemptAt);
  assert.doesNotMatch(failed.lastError || '', /Secret provider diagnostics/);
  assert.equal((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status, 'CONFIRMED');
  await db.orderEmailNotification.update({
    where: { id: queued.id },
    data: { nextAttemptAt: new Date(0) },
  });
  await deliverOrderEmail(queued.id, async () => {});
  assert.equal((await notification(order.id)).status, 'SENT');
  assert.equal((await notification(order.id)).attempts, 2);
});

test('a post-DATA timeout reported by Nodemailer as CONN is not automatically resent', async () => {
  const order = await fixture();
  await updateOrderStatus(order.id, 'CONFIRMED', '');
  const queued = await notification(order.id);
  await deliverOrderEmail(queued.id, async () => {
    throw Object.assign(new Error('Socket closed after message data'), {
      code: 'ETIMEDOUT',
      command: 'CONN',
    });
  });
  const unknown = await notification(order.id);
  assert.equal(unknown.status, 'UNKNOWN');
  assert.equal(unknown.nextAttemptAt, null);
  let resends = 0;
  await deliverOrderEmail(queued.id, async () => {
    resends += 1;
  });
  await dispatchOrderEmails(order.id);
  assert.equal(resends, 0);
  assert.equal((await notification(order.id)).attempts, 1);
  await assert.rejects(() => retryOrderEmail(order.id, 'CONFIRMED', { confirmUnknown: false }));
});

test('real Nodemailer handles a local SMTP acceptance and a lost reply after DATA without duplicate delivery', async () => {
  const connections = new Set<Socket>();
  const captured: string[] = [];
  let dropAcknowledgement = false;
  const server = createServer((socket) => {
    connections.add(socket);
    socket.on('close', () => connections.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    socket.write('220 localhost test SMTP\r\n');
    let buffer = '';
    let dataMode = false;
    const data: string[] = [];
    socket.on('data', (chunk) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (dataMode) {
          if (line === '.') {
            captured.push(data.join('\r\n'));
            dataMode = false;
            if (dropAcknowledgement) socket.destroy();
            else socket.write('250 Message accepted\r\n');
          } else data.push(line);
        } else if (/^(EHLO|HELO) /i.test(line)) socket.write('250 localhost\r\n');
        else if (/^(MAIL FROM:|RCPT TO:)/i.test(line)) socket.write('250 OK\r\n');
        else if (line === 'DATA') {
          dataMode = true;
          socket.write('354 Send data\r\n');
        } else if (line === 'QUIT') socket.end('221 Bye\r\n');
        else socket.write('500 Unexpected test command\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const realCreateTransport = nodemailer.createTransport.bind(nodemailer);
  const replacement = mock.method(nodemailer, 'createTransport', (options: unknown) =>
    realCreateTransport({
      ...(options as Record<string, unknown>),
      host: '127.0.0.1',
      port,
      secure: false,
      requireTLS: false,
      auth: undefined,
      connectionTimeout: 1000,
      greetingTimeout: 1000,
      socketTimeout: 1000,
    }),
  );
  try {
    // All transport destinations are rewritten above to this local listener.
    process.env.SMTP_USER = 'contact@grandxstudio3d.com';
    process.env.SMTP_PASSWORD = 'unused-by-loopback-server';
    const accepted = await fixture();
    await updateOrderStatus(accepted.id, 'CONFIRMED', '');
    assert.equal((await notification(accepted.id)).status, 'SENT');
    assert.equal(captured.length, 1);
    assert.match(captured[0], /Content-Language: mk/);
    assert.match(captured[0], /From: GrandXStudio <contact@grandxstudio3d\.com>/);
    assert.match(captured[0], /charset=utf-8/i);

    dropAcknowledgement = true;
    const interrupted = await fixture();
    await updateOrderStatus(interrupted.id, 'CONFIRMED', '');
    const uncertain = await notification(interrupted.id);
    assert.equal(captured.length, 2, 'Both messages actually reached the local SMTP DATA handler.');
    assert.equal(uncertain.status, 'UNKNOWN');
    assert.equal(uncertain.nextAttemptAt, null);
    await dispatchOrderEmails(interrupted.id);
    assert.equal(
      captured.length,
      2,
      'A missing acceptance reply must not cause an automatic duplicate.',
    );
  } finally {
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
    replacement.mock.restore();
    for (const socket of connections) socket.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('interrupted sending becomes unknown and only explicit reconciliation can resend it', async () => {
  const order = await fixture();
  await updateOrderStatus(order.id, 'CONFIRMED', '');
  const queued = await notification(order.id);
  await db.orderEmailNotification.update({
    where: { id: queued.id },
    data: {
      status: 'SENDING',
      attempts: 1,
      nextAttemptAt: null,
      lockedAt: new Date(Date.now() - 11 * 60_000),
    },
  });
  assert.equal((await getOrderEmailState(order.id))[0].status, 'UNKNOWN');
  assert.equal((await notification(order.id)).lockedAt, null);
  await assert.rejects(() => retryOrderEmail(order.id, 'CONFIRMED', { confirmUnknown: false }), {
    status: 409,
  });
  let sends = 0;
  let messageId = '';
  const replacement = mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async (message: { messageId: string }) => {
      sends += 1;
      messageId = message.messageId;
      return { accepted: [email], rejected: [] };
    },
    close: () => {},
  }));
  try {
    process.env.SMTP_USER = 'contact@grandxstudio3d.com';
    process.env.SMTP_PASSWORD = 'unused-by-transport-double';
    await retryOrderEmail(order.id, 'CONFIRMED', { confirmUnknown: true });
    assert.equal(sends, 1);
    assert.equal(messageId, `<order-${queued.id}@grandxstudio3d.com>`);
    assert.equal((await notification(order.id)).status, 'SENT');
    await assert.rejects(() => retryOrderEmail(order.id, 'CONFIRMED', { confirmUnknown: true }), {
      status: 409,
    });
    assert.equal(sends, 1);
  } finally {
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
    replacement.mock.restore();
  }
});

test('automatic SMTP retries stop after five failed attempts', async () => {
  const order = await fixture();
  await updateOrderStatus(order.id, 'CONFIRMED', '');
  const queued = await notification(order.id);
  let sends = 0;
  for (let attempt = 1; attempt <= 5; attempt++) {
    await db.orderEmailNotification.update({
      where: { id: queued.id },
      data: { nextAttemptAt: new Date(0) },
    });
    await deliverOrderEmail(queued.id, async () => {
      sends += 1;
      throw Object.assign(new Error('Temporary rejection'), {
        command: 'RCPT TO',
        responseCode: 451,
      });
    });
    const row = await notification(order.id);
    assert.equal(row.status, 'FAILED');
    assert.equal(row.attempts, attempt);
    assert.equal(row.nextAttemptAt === null, attempt === 5);
  }
  await deliverOrderEmail(queued.id, async () => {
    sends += 1;
  });
  assert.equal(sends, 5);
});

test('missing addresses and superseded notifications never call the sender', async () => {
  let sends = 0;
  const capture = async () => {
    sends += 1;
  };
  const missing = await fixture('NEW', '');
  await updateOrderStatus(missing.id, 'CONFIRMED', '');
  const missingMessage = await notification(missing.id);
  await deliverOrderEmail(missingMessage.id, capture);
  assert.equal((await notification(missing.id)).status, 'SKIPPED');

  for (const ending of ['CANCELLED', 'SHIPPED', 'DELIVERED'] as const) {
    const order = await fixture();
    await updateOrderStatus(order.id, 'CONFIRMED', '');
    const message = await notification(order.id);
    await db.order.update({ where: { id: order.id }, data: { status: ending } });
    await deliverOrderEmail(message.id, capture);
    assert.equal((await notification(order.id)).status, 'SKIPPED', ending);
  }
  const shipped = await fixture('READY');
  await updateOrderStatus(shipped.id, 'SHIPPED', '');
  const shippedMessage = await notification(shipped.id, 'SHIPPED');
  await updateOrderStatus(shipped.id, 'DELIVERED', '');
  await deliverOrderEmail(shippedMessage.id, capture);
  assert.equal((await notification(shipped.id, 'SHIPPED')).status, 'SKIPPED');

  const pickupMethod = await db.shippingMethod.create({
    data: { name: tag + '-pickup', kind: 'PICKUP', enabled: false },
  });
  shippingIds.push(pickupMethod.id);
  const pickup = await fixture('READY');
  await db.order.update({ where: { id: pickup.id }, data: { shippingMethodId: pickupMethod.id } });
  await updateOrderStatus(pickup.id, 'SHIPPED', '');
  const pickupMessage = await notification(pickup.id, 'SHIPPED');
  await deliverOrderEmail(pickupMessage.id, capture);
  assert.equal((await notification(pickup.id, 'SHIPPED')).status, 'SKIPPED');
  assert.equal(sends, 0);
});

test('manual confirmed creation queues once, while a recorded historical delivery does not send', async () => {
  const input = {
    idempotencyKey: randomUUID(),
    date: studioDay(),
    status: 'CONFIRMED',
    paid: false,
    paymentMethod: 'CASH_ON_DELIVERY',
    fulfillment: 'DELIVERY',
    shipping: 150,
    adjustStock: false,
    firstName: 'Ема',
    lastName: 'Тест',
    email,
    phone: '070000000',
    street: 'Test 1',
    city: 'Скопје',
    postalCode: '1000',
    internalNotes: 'Private manual note',
    items: [
      {
        productId: '',
        variantId: '',
        name: 'Рамка',
        details: 'Боја: бела',
        quantity: 1,
        unitPrice: 500,
      },
    ],
  };
  const first = await createManualOrder(input, adminId);
  const repeated = await createManualOrder(input, adminId);
  orderIds.push(first.id);
  assert.equal(first.id, repeated.id);
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: first.id } }), 1);
  const historical = await createManualOrder(
    { ...input, idempotencyKey: randomUUID(), status: 'DELIVERED', paid: true },
    adminId,
  );
  orderIds.push(historical.id);
  assert.equal(await db.orderEmailNotification.count({ where: { orderId: historical.id } }), 0);
});

test('accepted event quote creates one confirmation email and retries keep that single notification', async () => {
  // Match the same actual eligible shipping method used by the quote acceptor.
  const subtotal = 5000;
  const methods = await db.shippingMethod.findMany({
    where: { enabled: true, country: 'MK', kind: { in: ['STANDARD', 'FREE'] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const shipping =
    methods.find(
      (m) => m.kind === 'FREE' && (m.freeThreshold === null || subtotal >= m.freeThreshold),
    ) ?? methods.find((m) => m.kind === 'STANDARD');
  assert.ok(shipping, 'Seed an eligible MK shipping method in the test database.');
  const fee =
    shipping.kind === 'FREE' ||
    (shipping.freeThreshold !== null && subtotal >= shipping.freeThreshold)
      ? 0
      : shipping.price;
  const event = await db.eventOrderRequest.create({
    data: {
      requestKey: randomUUID(),
      fingerprint: 'e'.repeat(64),
      productName: 'Подароци',
      name: 'Ема Тест',
      email,
      phone: '070000000',
      quantity: 10,
      eventDate: shiftDay(studioDay(), 10),
      readyBy: shiftDay(studioDay(), 5),
      notes: 'QA event',
      status: 'QUOTE_SENT',
      revision: 1,
      unitPrice: 500,
      shipping: fee,
      shippingId: shipping.id,
      shippingName: shipping.name,
    },
  });
  const token = eventReviewPath(event.id).split('/').pop()!;
  const address = {
    revision: 1,
    consent: true,
    street: 'Test 1',
    city: 'Скопје',
    postalCode: '1000',
  };
  const first = await acceptEventQuote(event.id, token, address);
  const again = await acceptEventQuote(event.id, token, address);
  assert.equal(first.number, again.number);
  const order = await db.order.findUniqueOrThrow({ where: { number: first.number } });
  orderIds.push(order.id);
  const rows = await getOrderEmailState(order.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'CONFIRMED');
  assert.equal(rows[0].status, 'PENDING');
});
