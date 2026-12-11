import { requireAdminPage } from '@/lib/admin-access';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { money } from '@/lib/utils';
import { AdminHeading } from '@/components/admin-shared';
import { StatusForm } from '@/components/admin-forms';
import { statusTransitions } from '@/lib/checkout';
import { OrderRewardsControls } from '@/components/rewards-admin-forms';
import { paymentLabels } from '@/lib/manual-order-rules';
import { OrderEmailStatus } from '@/components/order-email-status';
import { getOrderEmailConfiguration, getOrderEmailState } from '@/lib/order-email';
export default async function OrderDetails({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const o = await db.order.findUnique({
    where: { id: (await params).id },
    include: {
      items: { include: { selections: true } },
      history: { orderBy: { createdAt: 'asc' } },
      enteredBy: { select: { name: true } },
    },
  });
  if (!o) notFound();
  const emailState = await getOrderEmailState(o.id);
  return (
    <>
      <AdminHeading
        title={o.number}
        sub={`${o.orderedAt.toLocaleDateString('mk-MK', { timeZone: 'Europe/Skopje' })} · ${o.source === 'MANUAL' ? 'Manual / in-person order' : 'Website order'} · ${paymentLabels[o.paymentMethod] || o.paymentMethod}`}
      />
      <div className="two-column">
        <div className="stack">
          <section className="panel">
            <h2>Order items</h2>
            {o.items.map((i) => (
              <div className="checkout-item" key={i.id}>
                <div>
                  <b>{i.name}</b>
                  {i.rewardGift && (
                    <p className="status-pill">REWARD GIFT · {o.giftPoints} POINTS</p>
                  )}
                  <p>
                    {i.variantName} · {i.sku}
                  </p>
                  <p className="small muted">
                    {i.quantity} × {money(i.unitPrice)}
                  </p>
                  {i.selections.map((s) => (
                    <p className="small" key={s.id}>
                      {s.optionName}: {s.value}
                    </p>
                  ))}
                  {i.madeToOrder && (
                    <span className="status-pill production-pill">
                      {o.status === 'DELIVERED'
                        ? 'MADE TO ORDER'
                        : 'MADE TO ORDER — PRODUCTION REQUIRED'}
                    </span>
                  )}
                </div>
                <b>{money(i.subtotal)}</b>
              </div>
            ))}
            <div className="totals">
              <div>
                <span>Subtotal</span>
                <b>{money(o.subtotal)}</b>
              </div>
              <div>
                <span>{o.shippingName}</span>
                <b>{money(o.shipping)}</b>
              </div>
              {o.rewardDiscount > 0 && (
                <div>
                  <span>Rewards discount</span>
                  <b>−{money(o.rewardDiscount)}</b>
                </div>
              )}
              <div>
                <h3>Total</h3>
                <h3>{money(o.total)}</h3>
              </div>
            </div>
          </section>
          <section className="panel">
            <h2>Customer</h2>
            <p>
              <b>
                {o.firstName} {o.lastName}
              </b>
              <br />
              {o.phone && <a href={`tel:${o.phone}`}>{o.phone}</a>}
              <br />
              {o.email}
              <br />
              {o.street}
              <br />
              {o.postalCode} {o.city}
              <br />
              {o.country}
            </p>
            {o.source === 'MANUAL' && (
              <p className="form-note">
                Entered {o.createdAt.toLocaleString('mk-MK', { timeZone: 'Europe/Skopje' })}
                {o.enteredBy ? ` by ${o.enteredBy.name}` : ''}. Sale date may differ from the entry
                date.
              </p>
            )}
            {o.notes && (
              <div className="notice editor-section">
                <b>Customer notes</b>
                <p className="pre-line">{o.notes}</p>
              </div>
            )}
          </section>
        </div>
        <div className="stack">
          <section className="panel">
            <h2>{o.source === 'MANUAL' ? 'Payment & refunds' : 'Payment & rewards'}</h2>
            {o.source !== 'MANUAL' && (
              <p>
                {o.pointsCredited} points credited · {o.pointsEarned} originally earned
              </p>
            )}
            {o.paidAt && (
              <p className="form-note">
                Payment recorded for{' '}
                {o.paidAt.toLocaleDateString('mk-MK', { timeZone: 'Europe/Skopje' })}.
              </p>
            )}
            {o.refundedProducts > 0 && <p>Product refunds recorded: {money(o.refundedProducts)}</p>}
            <OrderRewardsControls
              hasRewards={!!o.rewardsUserId}
              order={{
                id: o.id,
                status: o.status,
                paid: !!o.paidAt,
                subtotal: o.subtotal,
                rewardDiscount: o.rewardDiscount,
                giftPoints: o.giftPoints,
                refundedProducts: o.refundedProducts,
                giftReturned: o.giftReturned,
              }}
            />
          </section>
          <section className="panel">
            <h2>Manage order</h2>
            <StatusForm
              endpoint={`/api/admin/orders/${o.id}`}
              status={o.status}
              allowed={statusTransitions[o.status]}
              notes={o.internalNotes}
            />
            <p className="form-note">
              Cancellation restores tracked stock once. Delivered and cancelled orders are final.
            </p>
          </section>
          <OrderEmailStatus
            orderId={o.id}
            recipient={o.email}
            history={o.history.map((entry) => entry.status)}
            configuration={getOrderEmailConfiguration()}
            rows={emailState.map((entry) => ({
              kind: entry.kind,
              status: entry.status,
              sentAt: entry.sentAt?.toISOString() ?? null,
              sentAtLabel:
                entry.sentAt?.toLocaleString('mk-MK', { timeZone: 'Europe/Skopje' }) ?? null,
              lastError: entry.lastError,
              attempts: entry.attempts,
            }))}
          />
          <section className="panel">
            <h2>Timeline</h2>
            <ol className="timeline">
              {o.history.map((h) => (
                <li key={h.id}>
                  <b>{h.status.replaceAll('_', ' ')}</b>
                  <span>{h.createdAt.toLocaleString('mk-MK', { timeZone: 'Europe/Skopje' })}</span>
                  {h.note && <p className="small">{h.note}</p>}
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </>
  );
}
