import nodemailer from 'nodemailer';
import { z } from 'zod';

const email = z.email().max(254);
export function getOrderEmailConfiguration() {
  const user = process.env.SMTP_USER?.trim() || '';
  const from = process.env.SMTP_FROM?.trim() || 'contact@grandxstudio3d.com';
  const host = process.env.SMTP_HOST?.trim() || 'smtp.hostinger.com';
  const port = Number(process.env.SMTP_PORT || '465');
  const missing: string[] = [];
  if (!email.safeParse(user).success) missing.push('SMTP_USER');
  if (!process.env.SMTP_PASSWORD) missing.push('SMTP_PASSWORD');
  if (!email.safeParse(from).success || from.toLowerCase() !== user.toLowerCase())
    missing.push('SMTP_FROM (исто како SMTP_USER)');
  if (!/^[a-z0-9.-]+$/i.test(host)) missing.push('SMTP_HOST');
  if (port !== 465 && port !== 587) missing.push('SMTP_PORT (465 или 587)');
  return { configured: missing.length === 0, from, missing };
}

export type OrderEmailMessage = {
  to: string;
  messageId: string;
  subject: string;
  text: string;
  html: string;
};
export type OrderEmailSender = (message: OrderEmailMessage) => Promise<void>;

export const sendSmtpEmail: OrderEmailSender = async (message) => {
  const config = getOrderEmailConfiguration();
  if (!config.configured)
    throw Object.assign(new Error('SMTP configuration missing'), { code: 'ECONFIG' });
  if (!email.safeParse(message.to).success)
    throw Object.assign(new Error('Invalid recipient'), { code: 'EENVELOPE' });
  const port = Number(process.env.SMTP_PORT || '465');
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST?.trim() || 'smtp.hostinger.com',
    port,
    secure: port === 465,
    requireTLS: true,
    auth: { user: process.env.SMTP_USER!.trim(), pass: process.env.SMTP_PASSWORD! },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
  try {
    const result = await transport.sendMail({
      ...message,
      from: { name: 'GrandXStudio', address: config.from },
      replyTo: config.from,
      headers: { 'Auto-Submitted': 'auto-generated', 'Content-Language': 'mk' },
      signal: AbortSignal.timeout(60000),
    });
    if (
      !result.accepted?.some(
        (address) => String(address).toLowerCase() === message.to.toLowerCase(),
      )
    )
      throw Object.assign(new Error('Recipient not accepted'), { code: 'EENVELOPE' });
  } finally {
    transport.close();
  }
};

// Never store or expose provider error text: it can contain customer addresses or credentials.
export function classifySmtpFailure(error: unknown): {
  status: 'FAILED' | 'UNKNOWN';
  message: string;
  retryable: boolean;
} {
  const e = (error && typeof error === 'object' ? error : {}) as {
    code?: string;
    command?: string;
    responseCode?: number;
    timeoutType?: string;
    originalCode?: string;
  };
  if (e.code === 'ECONFIG')
    return {
      status: 'FAILED',
      message: 'Постави ги SMTP податоците во Hostinger.',
      retryable: false,
    };
  if (e.code === 'EAUTH' || e.responseCode === 535)
    return {
      status: 'FAILED',
      message: 'Најавата на е-поштата не успеа. Провери ги SMTP податоците.',
      retryable: false,
    };
  if (e.responseCode && e.responseCode >= 400 && e.responseCode < 600)
    return {
      status: 'FAILED',
      message: 'Серверот за е-пошта ја одби пораката.',
      retryable: e.responseCode < 500,
    };
  if (e.code === 'EENVELOPE')
    return { status: 'FAILED', message: 'Адресата на примачот не е прифатена.', retryable: false };
  if (
    ['EDNS', 'ECONNREFUSED', 'ETLS'].includes(e.code || '') ||
    e.originalCode === 'ECONNREFUSED' ||
    (e.code === 'ETIMEDOUT' &&
      ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT'].includes(e.timeoutType || ''))
  )
    return {
      status: 'FAILED',
      message: 'Не успеа поврзувањето со серверот за е-пошта.',
      retryable: true,
    };
  // A lost connection after DATA can mean the server accepted the message but its
  // acknowledgement was lost. SMTP has no idempotency guarantee: do not retry blindly.
  return {
    status: 'UNKNOWN',
    message: 'Не е потврдено дали серверот ја прифатил пораката. Провери пред повторно испраќање.',
    retryable: false,
  };
}
