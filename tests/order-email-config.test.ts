import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { classifySmtpFailure, getOrderEmailConfiguration, sendSmtpEmail } from '../src/lib/smtp';

function configuredEnvironment(overrides: Record<string, string | undefined>, run: () => void) {
  const values = {
    SMTP_HOST: 'smtp.hostinger.com',
    SMTP_PORT: '465',
    SMTP_USER: 'contact@grandxstudio3d.com',
    SMTP_PASSWORD: 'private-test-password',
    SMTP_FROM: 'contact@grandxstudio3d.com',
    ...overrides,
  };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('Hostinger SMTP readiness requires credentials, matching sender and encrypted SMTP ports', () => {
  configuredEnvironment({}, () => {
    const config = getOrderEmailConfiguration();
    assert.equal(config.configured, true);
    assert.equal(config.from, 'contact@grandxstudio3d.com');
    assert.deepEqual(config.missing, []);
    assert.doesNotMatch(JSON.stringify(config), /private-test-password/);
  });
  configuredEnvironment({ SMTP_PORT: '587' }, () => {
    assert.equal(getOrderEmailConfiguration().configured, true);
  });
  for (const patch of [
    { SMTP_USER: undefined },
    { SMTP_PASSWORD: undefined },
    { SMTP_FROM: 'different@example.test' },
    { SMTP_USER: 'contact@example.test\r\nBcc:someone@example.test' },
    { SMTP_FROM: 'GrandX <contact@grandxstudio3d.com>' },
    { SMTP_HOST: 'smtp.hostinger.com/path' },
    { SMTP_PORT: '25' },
    { SMTP_PORT: 'not-a-number' },
  ])
    configuredEnvironment(patch, () => {
      assert.equal(getOrderEmailConfiguration().configured, false, JSON.stringify(patch));
      assert.ok(getOrderEmailConfiguration().missing.length);
    });
});

test('known negative SMTP replies are retryable only for temporary failures', () => {
  for (const code of [421, 450, 451, 452]) {
    const failure = classifySmtpFailure({ command: 'DATA', responseCode: code });
    assert.equal(failure.status, 'FAILED');
    assert.equal(failure.retryable, true);
  }
  for (const error of [
    { code: 'EAUTH' },
    { responseCode: 535 },
    { responseCode: 550 },
    { code: 'EENVELOPE' },
    { code: 'ECONFIG' },
  ]) {
    const failure = classifySmtpFailure(error);
    assert.equal(failure.status, 'FAILED');
    assert.equal(failure.retryable, false);
  }
  for (const error of [
    { code: 'EDNS' },
    { code: 'ECONNREFUSED' },
    { code: 'ESOCKET', command: 'CONN', originalCode: 'ECONNREFUSED' },
    { code: 'ETLS' },
    { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'CONNECT_TIMEOUT' },
    { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'GREETING_TIMEOUT' },
    { code: 'ETIMEDOUT', command: 'STARTTLS', timeoutType: 'UPGRADE_TIMEOUT' },
  ]) {
    const failure = classifySmtpFailure(error);
    assert.equal(failure.status, 'FAILED');
    assert.equal(failure.retryable, true);
  }
});

test('uncertain delivery after DATA remains unknown and provider diagnostics remain private', () => {
  for (const error of [
    { code: 'ETIMEDOUT', command: 'DATA' },
    { code: 'ESOCKET', command: 'DATA' },
    // Nodemailer can label a connection lost after DATA as CONN. The command
    // alone cannot prove that the server never accepted the message.
    { code: 'ECONNECTION', command: 'CONN' },
    { code: 'ETIMEDOUT', command: 'CONN' },
    { code: 'ESOCKET', command: 'CONN' },
    { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT' },
    { code: 'EPROTOCOL', command: 'CONN' },
    new Error('secret password and customer@example.test'),
    undefined,
  ]) {
    const failure = classifySmtpFailure(error);
    assert.equal(failure.status, 'UNKNOWN');
    assert.equal(failure.retryable, false);
    assert.doesNotMatch(failure.message, /secret password|customer@example\.test/);
  }
});

test('missing configuration is rejected before any SMTP connection', async () => {
  let result!: Promise<void>;
  configuredEnvironment({ SMTP_PASSWORD: undefined }, () => {
    result = sendSmtpEmail({
      to: 'local-only@example.test',
      messageId: '<test@example.test>',
      subject: 'Тест',
      text: 'Тест',
      html: '<p>Тест</p>',
    });
  });
  await assert.rejects(result, { code: 'ECONFIG' });
});

test('SMTP uses TLS, the business sender and Macedonian content headers, then closes its connection', async () => {
  for (const port of ['465', '587']) {
    let closed = false;
    let transportOptions: Record<string, unknown> = {};
    let envelope: Record<string, unknown> = {};
    const replacement = mock.method(nodemailer, 'createTransport', (options: unknown) => {
      transportOptions = options as Record<string, unknown>;
      return {
        sendMail: async (message: unknown) => {
          envelope = message as Record<string, unknown>;
          return { accepted: ['local-only@example.test'], rejected: [] };
        },
        close: () => {
          closed = true;
        },
      };
    });
    try {
      let delivery!: Promise<void>;
      configuredEnvironment({ SMTP_PORT: port }, () => {
        delivery = sendSmtpEmail({
          to: 'local-only@example.test',
          messageId: '<fixed-test@example.test>',
          subject: 'Вашата нарачка е потврдена',
          text: 'Ви благодариме.',
          html: '<p>Ви благодариме.</p>',
        });
      });
      await delivery;
      assert.equal(transportOptions.port, Number(port));
      assert.equal(transportOptions.secure, port === '465');
      assert.equal(transportOptions.requireTLS, true);
      assert.equal(transportOptions.disableFileAccess, true);
      assert.equal(transportOptions.disableUrlAccess, true);
      assert.equal(transportOptions.logger, false);
      assert.deepEqual(envelope.from, {
        name: 'GrandXStudio',
        address: 'contact@grandxstudio3d.com',
      });
      assert.equal(envelope.replyTo, 'contact@grandxstudio3d.com');
      assert.equal(envelope.messageId, '<fixed-test@example.test>');
      assert.deepEqual(envelope.headers, {
        'Auto-Submitted': 'auto-generated',
        'Content-Language': 'mk',
      });
      assert.equal(closed, true);
    } finally {
      replacement.mock.restore();
    }
  }
});

test('an SMTP result without the requested recipient is never treated as sent', async () => {
  let closed = false;
  const replacement = mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => ({ accepted: [], rejected: ['local-only@example.test'] }),
    close: () => {
      closed = true;
    },
  }));
  try {
    let delivery!: Promise<void>;
    configuredEnvironment({}, () => {
      delivery = sendSmtpEmail({
        to: 'local-only@example.test',
        messageId: '<rejected-test@example.test>',
        subject: 'Тест',
        text: 'Тест',
        html: '<p>Тест</p>',
      });
    });
    await assert.rejects(delivery, { code: 'EENVELOPE' });
    assert.equal(closed, true);
  } finally {
    replacement.mock.restore();
  }
});
