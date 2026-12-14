import { z } from 'zod';
import { sendTestEmail } from '@/lib/email-test';
import { errorResponse, originCheck, rateLimit, readJson, requireAdmin } from '@/lib/security';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    originCheck(request);
    await requireAdmin();
    z.object({})
      .strict()
      .parse(await readJson(request));
    // Shared across admins, with no request-controlled address or message body.
    await rateLimit(request, 'smtp-test-minute', 1, 60, 'studio-mailbox');
    await rateLimit(request, 'smtp-test-hour', 3, 3600, 'studio-mailbox');
    const result = await sendTestEmail();
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
