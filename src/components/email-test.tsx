'use client';

import { useState } from 'react';
import { api } from './api-form';
import type { EmailTestResult } from '@/lib/email-test';

export function EmailTest({ configured }: { configured: boolean }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EmailTestResult | null>(null);
  const [error, setError] = useState('');
  return (
    <section className="panel editor-section stack" aria-labelledby="email-test-title">
      <h2 id="email-test-title">Проверка на е-пошта</h2>
      <p>
        Испрати една тест-порака на <b>contact@grandxstudio3d.com</b> преку серверот за известувања
        за нарачки.
      </p>
      <p className="form-note">
        Тестот не создава нарачка и не менува приходи или залиха. Дозволени се најмногу три теста на
        час.
      </p>
      {!configured && (
        <p className="notice">
          Постави ги SMTP податоците во Hostinger Environment Variables и направи Redeploy.
        </p>
      )}
      <button
        type="button"
        className="button"
        disabled={!configured || busy || result !== null}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            setResult(await api('/api/admin/email-test', 'POST', {}));
          } catch (e) {
            // Do not automatically repeat a request: SMTP may have accepted it
            // even if the response to this browser was interrupted.
            setError(e instanceof Error ? e.message : 'Барањето е прекинато.');
            setResult({
              status: 'UNKNOWN',
              message: 'Не е потврден резултатот. Провери го сандачето пред нов обид.',
            });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Се испраќа…' : 'Испрати тест-порака'}
      </button>
      <div role="status" aria-live="polite">
        {error && <p className="error-text">{error}</p>}
        {result && (
          <p className={result.status === 'SENT' ? 'success-text' : 'form-note'}>
            {result.message}
          </p>
        )}
      </div>
      {result && (
        <p className="form-note">
          Не се испраќа повторно автоматски. За нов тест, прво провери го сандачето и обнови ја
          страницата.
        </p>
      )}
    </section>
  );
}
