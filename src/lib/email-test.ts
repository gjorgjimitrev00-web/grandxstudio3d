import { randomUUID } from 'node:crypto';
import { classifySmtpFailure, getOrderEmailConfiguration, sendSmtpEmail } from './smtp';

export const EMAIL_TEST_RECIPIENT = 'contact@grandxstudio3d.com';
export type EmailTestResult = { status: 'SENT' | 'FAILED' | 'UNKNOWN'; message: string };

/** One diagnostic message, using the same SMTP transport as real order mail. */
export async function sendTestEmail(): Promise<EmailTestResult> {
  if (!getOrderEmailConfiguration().configured)
    return {
      status: 'FAILED',
      message: 'Прво постави ги SMTP податоците во Hostinger и направи Redeploy.',
    };
  try {
    await sendSmtpEmail({
      to: EMAIL_TEST_RECIPIENT,
      messageId: `<smtp-test-${randomUUID()}@grandxstudio3d.com>`,
      subject: '[ТЕСТ] GrandXStudio — проверка на е-пошта',
      text: 'Здраво!\n\nОва е тест-порака испратена од веб-страницата на GrandXStudio преку истиот сервер што ги испраќа известувањата за нарачки.\n\nАко ја читаш оваа порака, тестот за прием на е-пошта е успешен. Ова не е вистинска нарачка и не е потребно плаќање.\n\nGrandXStudio\nhttps://grandxstudio3d.com',
      html: '<!doctype html><html lang="mk"><body style="margin:0;background:#f6f5f2;font-family:Arial,sans-serif;color:#222"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:white;border-top:5px solid #fe7f2d"><tr><td style="padding:28px"><p style="font-weight:bold;font-size:22px">GrandXStudio</p><h1 style="font-size:24px">Тест на е-пошта</h1><p>Здраво!</p><p style="line-height:1.6">Ова е тест-порака испратена од веб-страницата на GrandXStudio преку истиот сервер што ги испраќа известувањата за нарачки.</p><p style="line-height:1.6">Ако ја читаш оваа порака, тестот за прием на е-пошта е успешен.</p><p style="line-height:1.6"><strong>Ова не е вистинска нарачка и не е потребно плаќање.</strong></p><p><a href="https://grandxstudio3d.com" style="color:#222">grandxstudio3d.com</a></p></td></tr></table></td></tr></table></body></html>',
    });
    return {
      status: 'SENT',
      message:
        'Поштенскиот сервер ја прифати тест-пораката за contact@grandxstudio3d.com. Провери ги Inbox и Spam. Наслов: [ТЕСТ] GrandXStudio — проверка на е-пошта.',
    };
  } catch (error) {
    const failure = classifySmtpFailure(error);
    return { status: failure.status, message: failure.message };
  }
}
