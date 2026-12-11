import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { db } from './db';
import { HttpError } from './security';
import {
  renderOrderEmail,
  type OrderEmailKind,
  type OrderEmailSnapshot,
} from './order-email-template';
import {
  classifySmtpFailure,
  getOrderEmailConfiguration,
  sendSmtpEmail,
  type OrderEmailSender,
} from './smtp';
export { getOrderEmailConfiguration } from './smtp';
export type { OrderEmailSender } from './smtp';

const MAX_ATTEMPTS = 5;
const LEASE_MS = 10 * 60 * 1000;
const skippedRecipient = 'Нема важечка е-пошта за оваа нарачка.';
const superseded = 'Пораката е прескокната бидејќи нарачката веќе има понов статус.';

// Called ONLY on a new transition, within the same transaction as the order.
// Never backfill old orders when enabling mail or deploying this migration.
export async function enqueueOrderEmail(
  tx: Prisma.TransactionClient,
  orderId: string,
  kind: OrderEmailKind,
) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { items: { include: { selections: true } }, shippingMethod: true },
  });
  const recipient = order.email.trim().toLowerCase();
  const validRecipient = z.email().max(254).safeParse(recipient).success;
  const pickup = order.shippingMethod.kind === 'PICKUP';
  const snapshot: OrderEmailSnapshot = {
    number: order.number,
    firstName: order.firstName === 'Walk-in customer' ? '' : order.firstName,
    items: order.items.map((i) => ({
      name: i.name,
      variantName: i.variantName,
      quantity: i.quantity,
      subtotal: i.subtotal,
      rewardGift: i.rewardGift,
      selections: i.selections.map((s) => ({ optionName: s.optionName, value: s.value })),
    })),
    subtotal: order.subtotal,
    rewardDiscount: order.rewardDiscount,
    shipping: order.shipping,
    total: order.total,
    paid: !!order.paidAt,
    paymentMethod: order.paymentMethod,
    pickup,
  };
  const skip = !validRecipient
    ? skippedRecipient
    : kind === 'SHIPPED' && pickup
      ? 'Личното подигање нема известување за испорака.'
      : null;
  return tx.orderEmailNotification.upsert({
    where: { orderId_kind: { orderId, kind } },
    create: {
      orderId,
      kind,
      recipient: validRecipient ? recipient : '',
      snapshot: snapshot as unknown as Prisma.InputJsonValue,
      status: skip ? 'SKIPPED' : 'PENDING',
      lastError: skip,
      nextAttemptAt: skip ? null : new Date(),
    },
    update: {},
  });
}

async function expireSending(orderId?: string) {
  await db.orderEmailNotification.updateMany({
    where: {
      ...(orderId ? { orderId } : {}),
      status: 'SENDING',
      lockedAt: { lt: new Date(Date.now() - LEASE_MS) },
    },
    data: {
      status: 'UNKNOWN',
      lockedAt: null,
      nextAttemptAt: null,
      lastError:
        'Испраќањето е прекинато. Пораката можеби е испратена; провери пред повторен обид.',
    },
  });
}

export async function getOrderEmailState(orderId: string) {
  await expireSending(orderId);
  const rows = await db.orderEmailNotification.findMany({
    where: { orderId },
    orderBy: { createdAt: 'asc' },
    select: { kind: true, status: true, sentAt: true, lastError: true, attempts: true },
  });
  return rows.map((row) => ({
    ...row,
    kind: row.kind as OrderEmailKind,
    status: row.status as 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'SKIPPED',
  }));
}

// The injected sender is only used by isolated tests, never exposed to a request.
export async function deliverOrderEmail(id: string, send?: OrderEmailSender) {
  if (!send && !getOrderEmailConfiguration().configured) return;
  const now = new Date();
  const claimed = await db.orderEmailNotification.updateMany({
    where: {
      id,
      status: { in: ['PENDING', 'FAILED'] },
      attempts: { lt: MAX_ATTEMPTS },
      nextAttemptAt: { lte: now },
    },
    data: { status: 'SENDING', lockedAt: now, attempts: { increment: 1 }, nextAttemptAt: null },
  });
  if (!claimed.count) return;
  const row = await db.orderEmailNotification.findUniqueOrThrow({
    where: { id },
    include: { order: { select: { status: true } } },
  });
  const snapshot = row.snapshot as unknown as OrderEmailSnapshot;
  const outdated =
    row.order.status === 'CANCELLED' ||
    row.order.status === 'DELIVERED' ||
    (row.kind === 'CONFIRMED' && row.order.status === 'SHIPPED');
  if (outdated) {
    await db.orderEmailNotification.update({
      where: { id },
      data: { status: 'SKIPPED', lockedAt: null, lastError: superseded },
    });
    return;
  }
  try {
    const content = renderOrderEmail(snapshot, row.kind as OrderEmailKind);
    await (send || sendSmtpEmail)({
      to: row.recipient,
      messageId: `<order-${row.id}@grandxstudio3d.com>`,
      ...content,
    });
  } catch (error) {
    const failure = classifySmtpFailure(error);
    const delay = Math.min(60 * 60 * 1000, 60000 * 2 ** (row.attempts - 1));
    await db.orderEmailNotification.update({
      where: { id },
      data: {
        status: failure.status,
        lockedAt: null,
        lastError: failure.message,
        nextAttemptAt:
          failure.retryable && row.attempts < MAX_ATTEMPTS ? new Date(Date.now() + delay) : null,
      },
    });
    return;
  }
  // If this DB write fails after SMTP acceptance, leave SENDING for manual
  // reconciliation. An automatic repeat could duplicate a delivered email.
  await db.orderEmailNotification.update({
    where: { id },
    data: { status: 'SENT', sentAt: new Date(), lockedAt: null, lastError: null },
  });
}

export async function dispatchOrderEmails(orderId?: string) {
  await expireSending(orderId);
  if (!getOrderEmailConfiguration().configured) return;
  const rows = await db.orderEmailNotification.findMany({
    where: {
      ...(orderId ? { orderId } : {}),
      status: { in: ['PENDING', 'FAILED'] },
      nextAttemptAt: { lte: new Date() },
      attempts: { lt: MAX_ATTEMPTS },
    },
    orderBy: { createdAt: 'asc' },
    take: 10,
    select: { id: true },
  });
  for (const row of rows) await deliverOrderEmail(row.id);
}

export async function dispatchOrderEmailsSafely(orderId: string) {
  try {
    await dispatchOrderEmails(orderId);
  } catch {
    console.error(
      'Order email dispatch interrupted; the saved notification can be reviewed in admin.',
    );
  }
}

export async function retryOrderEmail(
  orderId: string,
  kind: OrderEmailKind,
  options: { confirmUnknown: boolean },
) {
  await expireSending(orderId);
  const row = await db.orderEmailNotification.findUnique({
    where: { orderId_kind: { orderId, kind } },
  });
  if (!row) throw new HttpError(404, 'Нема зачувана е-порака за овој статус.');
  if (row.status === 'SENT' || row.status === 'SKIPPED')
    throw new HttpError(409, 'Оваа е-порака веќе е обработена.');
  if (row.status === 'SENDING') throw new HttpError(409, 'Пораката веќе се испраќа.');
  if (row.status === 'UNKNOWN' && !options.confirmUnknown)
    throw new HttpError(
      409,
      'Потврди повторно испраќање откако ќе провериш дали пораката веќе е испратена.',
    );
  if (!getOrderEmailConfiguration().configured)
    throw new HttpError(
      503,
      'Прво постави ги SMTP податоците во Hostinger и повторно објави ја апликацијата.',
    );
  const changed = await db.orderEmailNotification.updateMany({
    where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
    data: {
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: new Date(),
      lockedAt: null,
      lastError: null,
    },
  });
  if (!changed.count)
    throw new HttpError(409, 'Статусот на е-пораката е променет. Обнови ја страницата.');
  await dispatchOrderEmailsSafely(orderId);
}
