import { dispatchOrderEmails } from './order-email';

const runtime = globalThis as unknown as {
  orderEmailTimer?: ReturnType<typeof setInterval>;
  orderEmailRunning?: boolean;
};
export function startOrderEmailWorker() {
  if (runtime.orderEmailTimer) return;
  const tick = async () => {
    if (runtime.orderEmailRunning) return;
    runtime.orderEmailRunning = true;
    try {
      await dispatchOrderEmails();
    } catch {
      console.error('Order email queue temporarily unavailable; retrying on the next tick.');
    } finally {
      runtime.orderEmailRunning = false;
    }
  };
  // A durable MySQL outbox plus a Node interval works on this store's long-lived
  // Hostinger server. Restarting the process resumes pending work, never SENT.
  runtime.orderEmailTimer = setInterval(() => {
    void tick();
  }, 60000);
  runtime.orderEmailTimer.unref();
}
