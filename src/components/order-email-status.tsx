'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from './api-form';

type EmailKind = 'CONFIRMED' | 'SHIPPED';
type EmailStatus = 'PENDING' | 'SENDING' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'SKIPPED';
type EmailState = {
  kind: EmailKind;
  status: EmailStatus;
  sentAt?: string | null;
  sentAtLabel?: string | null;
  lastError?: string | null;
  attempts: number;
};

const labels: Record<EmailStatus, string> = {
  PENDING: 'Чека испраќање',
  SENDING: 'Се испраќа',
  SENT: 'Испратена до поштенскиот сервер',
  FAILED: 'Не е испратена',
  UNKNOWN: 'Испраќањето не е потврдено',
  SKIPPED: 'Прескокната',
};

export function OrderEmailStatus({
  orderId,
  recipient,
  history,
  rows,
  configuration,
}: {
  orderId: string;
  recipient: string;
  history: string[];
  rows: EmailState[];
  configuration: { configured: boolean; from: string; missing: string[] };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<EmailKind | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const sending = rows.some((row) => row.status === 'SENDING');

  useEffect(() => {
    if (!sending) return;
    const timer = window.setInterval(() => router.refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [sending, router]);

  async function retry(row: EmailState) {
    const confirmUnknown = row.status === 'UNKNOWN';
    if (
      confirmUnknown &&
      !window.confirm(
        'Поштенскиот сервер можеби веќе ја прифатил оваа порака. Провери го поштенското сандаче пред повторен обид. Дали сепак сакаш повторно да ја испратиш? Купувачот може да добие дупликат.',
      )
    )
      return;
    setBusy(row.kind);
    setMessage('');
    setFailed(false);
    try {
      await api(`/api/admin/orders/${orderId}/emails/${row.kind}`, 'POST', { confirmUnknown });
      setMessage('Обидот е завршен. Провери го статусот подолу.');
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : 'Обидот не успеа. Обиди се повторно.');
    } finally {
      setBusy(null);
      router.refresh();
    }
  }

  return (
    <section className="panel stack" aria-labelledby="order-email-heading">
      <h2 id="order-email-heading">Е-пораки до купувачот</h2>
      <p className="form-note">
        Автоматски пораки на македонски при потврдување и испраќање на нарачката.
      </p>
      <p className="small" style={{ overflowWrap: 'anywhere' }}>
        <b>До:</b> {recipient || 'Не е внесена е-пошта'}
        <br />
        <b>Од:</b> {configuration.from || 'Не е поставена адреса'}
      </p>
      {!configuration.configured && (
        <div className="notice" role="status">
          <b>Испраќањето е неактивно.</b>
          <p className="small">
            Постави ги податоците за е-пошта во Hostinger Environment Variables и направи Redeploy.
          </p>
          {configuration.missing.length > 0 && (
            <p className="small" style={{ overflowWrap: 'anywhere' }}>
              Провери: {configuration.missing.join(', ')}.
            </p>
          )}
        </div>
      )}
      {!recipient && (
        <p className="form-note">
          За оваа нарачка нема адреса на која може да се испрати е-порака.
        </p>
      )}
      {(['CONFIRMED', 'SHIPPED'] as const).map((kind) => {
        const row = rows.find((entry) => entry.kind === kind);
        const happened = history.includes(kind);
        const canRetry = row && ['PENDING', 'FAILED', 'UNKNOWN'].includes(row.status);
        return (
          <div className="stack" key={kind}>
            <h3>{kind === 'CONFIRMED' ? 'Потврда на нарачката' : 'Известување за испраќање'}</h3>
            {row ? (
              <>
                <p className="small">
                  <b>{labels[row.status]}</b>
                  {row.sentAt && (
                    <>
                      {' · '}
                      <time dateTime={row.sentAt}>{row.sentAtLabel}</time>
                    </>
                  )}
                </p>
                {row.lastError && <p className="small form-note">{row.lastError}</p>}
                {row.status === 'UNKNOWN' && (
                  <p className="small form-note">
                    Пораката можеби е веќе испратена. Провери пред повторен обид за да избегнеш
                    дупликат.
                  </p>
                )}
                {canRetry && (
                  <button
                    type="button"
                    className="button outline"
                    disabled={busy !== null || !configuration.configured}
                    onClick={() => retry(row)}
                  >
                    {busy === kind
                      ? 'Се обработува…'
                      : row.status === 'PENDING'
                        ? 'Испрати ја пораката'
                        : 'Обиди се повторно'}
                  </button>
                )}
              </>
            ) : (
              <p className="small form-note">
                {happened
                  ? 'Нема евидентирана е-порака. За претходните промени на статус не се испраќаат пораки наназад.'
                  : kind === 'CONFIRMED'
                    ? 'Автоматска порака при нова потврда на нарачката.'
                    : 'Автоматска порака при ново означување како испратена.'}
              </p>
            )}
          </div>
        );
      })}
      {message && (
        <p role={failed ? 'alert' : 'status'} className={failed ? 'error-text' : 'form-note'}>
          {message}
        </p>
      )}
      <p className="form-note">
        Статусот „Испратена до поштенскиот сервер“ значи дека серверот ја прифатил пораката. Не
        потврдува дека купувачот ја прочитал или дека е во неговото влезно сандаче.
      </p>
      <button
        type="button"
        className="button outline"
        disabled={busy !== null}
        onClick={() => router.refresh()}
      >
        Освежи статус
      </button>
    </section>
  );
}
