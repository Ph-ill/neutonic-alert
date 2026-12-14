import { ResendEmail } from '../../src/adapters/resend.js';
import { adminAction, adminSnapshot } from '../../src/core/admin.js';
import { one } from '../../src/core/shared.js';
import { sample, type setup } from './support.js';

type Harness = ReturnType<typeof setup>;
export const alerts = (h: Harness) => h.d.email.messages.filter(m => m.subject === 'Neutonic Japan stock alert');
export const queued = (h: Harness) => one<{ id: string }>(h.d, "SELECT id FROM alert_queue WHERE status='queued'")!.id;

export function rejectStock(h: Harness, status: number) {
  const calls: typeof h.d.email.messages = [];
  const send = h.d.email.send.bind(h.d.email);
  const resend = new ResendEmail('test', 'test', async () => new Response(null, { status }));
  h.d.email.send = async m => {
    if (m.unsubscribeUrl === null) return send(m);
    calls.push(m);
    return resend.send(m);
  };
  return { calls, send };
}

export async function override(h: Harness) {
  const broken = sample(undefined, {}, +h.d.now());
  broken.html = broken.html.replace('corePrice_desktop', 'newSelector');
  const findingId = await h.make(broken).submit();
  const actor = { subject: 'phill', email: h.d.config.adminEmail };
  await adminSnapshot(h.d, actor, findingId);
  await adminAction(h.d, actor, { action: 'override', findingId, confirmation: 'OVERRIDE' });
  return findingId;
}
