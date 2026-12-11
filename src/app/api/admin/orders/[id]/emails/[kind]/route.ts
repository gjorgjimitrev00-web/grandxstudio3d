import { z } from 'zod';
import { retryOrderEmail } from '@/lib/order-email';
import {
  errorResponse,
  HttpError,
  originCheck,
  rateLimit,
  readJson,
  requireAdmin,
} from '@/lib/security';

export const runtime = 'nodejs';
const retrySchema = z.object({ confirmUnknown: z.boolean().default(false) }).strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; kind: string }> },
) {
  try {
    originCheck(request);
    const admin = await requireAdmin();
    await rateLimit(request, 'order-email-retry', 20, 3600, admin.id);
    const { id, kind } = await context.params;
    if (kind !== 'CONFIRMED' && kind !== 'SHIPPED')
      throw new HttpError(400, 'Непознат вид на е-порака.');
    const { confirmUnknown } = retrySchema.parse(await readJson(request));
    await retryOrderEmail(id, kind, { confirmUnknown });
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
