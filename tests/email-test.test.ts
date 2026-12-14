import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { EMAIL_TEST_RECIPIENT, sendTestEmail, type EmailTestResult } from '../src/lib/email-test';

async function withMailEnvironment(
  values: Record<string, string | undefined>,
  run: () => Promise<void>,
) {
  const configured = {
    SMTP_HOST: 'smtp.hostinger.com',
    SMTP_PORT: '465',
    SMTP_USER: 'contact@grandxstudio3d.com',
    SMTP_PASSWORD: 'local-test-only-password',
    SMTP_FROM: 'contact@grandxstudio3d.com',
    ...values,
  };
  const previous = Object.fromEntries(
    Object.keys(configured).map((key) => [key, process.env[key]]),
  );
  try {
    for (const [key, value] of Object.entries(configured)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('the diagnostic sends exactly one clearly labelled Macedonian test to the studio mailbox', async () => {
  const messages: Record<string, unknown>[] = [];
  let closed = 0;
  const transport = mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async (message: unknown) => {
      messages.push(message as Record<string, unknown>);
      return { accepted: [EMAIL_TEST_RECIPIENT] };
    },
    close: () => closed++,
  }));
  try {
    await withMailEnvironment({}, async () => {
      // Even unexpected caller input cannot choose another recipient or content.
      const invoke = sendTestEmail as unknown as (ignored: unknown) => Promise<EmailTestResult>;
      const result = await invoke({ to: 'someone-else@example.test', subject: 'Untrusted' });
      assert.equal(result.status, 'SENT');
      assert.match(result.message, /сервер ја прифати/);
      assert.match(result.message, /Inbox и Spam/);
      assert.equal(messages.length, 1);
      const message = messages[0];
      assert.equal(message.to, 'contact@grandxstudio3d.com');
      assert.match(String(message.messageId), /^<smtp-test-[\da-f-]+@grandxstudio3d\.com>$/);
      assert.match(String(message.subject), /^\[ТЕСТ\] GrandXStudio/);
      assert.match(String(message.subject), /проверка на е-пошта/);
      for (const content of [message.text, message.html]) {
        assert.match(String(content), /Ова не е вистинска нарачка и не е потребно плаќање/);
        assert.doesNotMatch(String(content), /local-test-only-password|someone-else|Untrusted/);
      }
      assert.match(String(message.html), /lang="mk"/);
      assert.deepEqual(message.from, {
        name: 'GrandXStudio',
        address: 'contact@grandxstudio3d.com',
      });
      assert.equal(message.replyTo, EMAIL_TEST_RECIPIENT);
      assert.deepEqual(message.headers, {
        'Auto-Submitted': 'auto-generated',
        'Content-Language': 'mk',
      });
    });
    assert.equal(closed, 1);
  } finally {
    transport.mock.restore();
  }
});

test('missing mailbox credentials fail before any SMTP transport is created', async () => {
  const transport = mock.method(nodemailer, 'createTransport', () => {
    throw new Error('No connection should be attempted');
  });
  try {
    await withMailEnvironment({ SMTP_PASSWORD: undefined }, async () => {
      const result = await sendTestEmail();
      assert.equal(result.status, 'FAILED');
      assert.match(result.message, /SMTP податоците/);
      assert.equal(transport.mock.callCount(), 0);
    });
  } finally {
    transport.mock.restore();
  }
});

test('diagnostic errors remain private and neither definite nor uncertain failures automatically retry', async () => {
  for (const [error, status] of [
    [{ code: 'EAUTH', message: 'local-test-only-password' }, 'FAILED'],
    [{ responseCode: 451, message: 'Private server diagnostics' }, 'FAILED'],
    [
      {
        code: 'ETIMEDOUT',
        command: 'CONN',
        timeoutType: 'SOCKET_TIMEOUT',
        message: 'Private server diagnostics',
      },
      'UNKNOWN',
    ],
  ] as const) {
    let attempts = 0;
    let closed = 0;
    const transport = mock.method(nodemailer, 'createTransport', () => ({
      sendMail: async () => {
        attempts++;
        throw error;
      },
      close: () => closed++,
    }));
    try {
      await withMailEnvironment({}, async () => {
        const result = await sendTestEmail();
        assert.equal(result.status, status);
        assert.doesNotMatch(
          JSON.stringify(result),
          /local-test-only-password|Private server diagnostics/,
        );
        if (status === 'UNKNOWN') assert.match(result.message, /Провери пред повторно испраќање/);
      });
      assert.equal(attempts, 1);
      assert.equal(closed, 1);
    } finally {
      transport.mock.restore();
    }
  }
});
