import { isIP } from 'node:net';
export interface Config {
  cloudflaredIp: string; adminEmail: string; postalAddress: string;
  dataKey: Buffer; lookupKey: Buffer; botBearerToken: string; botHmacSecret: Buffer;
  turnstileSiteKey: string;
  turnstileSecretKey: string; resendApiKey: string; resendSuppressionReadToken: string;
  telegramBotToken: string; telegramChatId: string; accessAudience: string; accessTeamDomain: string;
  resendDailyLimit: number;
  smsEnabled: boolean; twilio?: { accountSid: string; authToken: string; from: string };
  databasePath: string; snapshotDirectory: string;
}
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value || /[\r\n]/.test(value)) throw new Error(`Missing or malformed ${name}`);
    return value;
  };
  const key = (name: string): Buffer => {
    const value = required(name);
    if (!/^[a-fA-F0-9]{64}$/.test(value)) throw new Error(`Malformed ${name}: expected 32 bytes hex`);
    return Buffer.from(value, 'hex');
  };
  const secret = (name: string): string => {
    const value = required(name);
    if (value.length < 32 || /\s/.test(value)) throw new Error(`Malformed ${name}`);
    return value;
  };
  if (env.SMS_ENABLED !== undefined && !['true', 'false'].includes(env.SMS_ENABLED)) throw new Error('Malformed SMS_ENABLED');
  const smsEnabled = env.SMS_ENABLED === 'true';
  const telegramBotToken = required('TELEGRAM_BOT_TOKEN');
  const telegramChatId = required('TELEGRAM_CHAT_ID');
  const accessTeamDomain = required('ACCESS_TEAM_DOMAIN');
  const resendApiKey = required('RESEND_API_KEY');
  const resendSuppressionReadToken = required('RESEND_SUPPRESSION_READ_TOKEN');
  if (!/^\d+:[A-Za-z0-9_-]{30,}$/.test(telegramBotToken)) throw new Error('Malformed TELEGRAM_BOT_TOKEN');
  if (!/^-?\d+$/.test(telegramChatId)) throw new Error('Malformed TELEGRAM_CHAT_ID');
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(accessTeamDomain)) throw new Error('Malformed ACCESS_TEAM_DOMAIN');
  for (const [name, value] of [['RESEND_API_KEY', resendApiKey], ['RESEND_SUPPRESSION_READ_TOKEN', resendSuppressionReadToken]]) {
    if (!value || !/^re_[A-Za-z0-9_-]{10,}$/.test(value)) throw new Error(`Malformed ${name}`);
  }
  const cloudflaredIp = env.CLOUDFLARED_IP?.trim() ?? '';
  if (cloudflaredIp && !isIP(cloudflaredIp)) throw new Error('Malformed CLOUDFLARED_IP');
  const adminEmail = required('ADMIN_EMAIL').toLowerCase();
  if (!/^[^ @]+@[^ @]+[.][^ @]+$/.test(adminEmail)) throw new Error('Malformed ADMIN_EMAIL');
  // 95 of the provider's 100/day, leaving margin for a send still in flight at midnight.
  const resendDailyLimit = Number(env.RESEND_DAILY_LIMIT ?? 95);
  if (!Number.isSafeInteger(resendDailyLimit) || resendDailyLimit < 1) throw new Error('Malformed RESEND_DAILY_LIMIT');
  const turnstileSiteKey = required('TURNSTILE_SITE_KEY');
  if (!/^[a-zA-Z0-9_-]{10,100}$/.test(turnstileSiteKey)) throw new Error('Malformed TURNSTILE_SITE_KEY');
  const config: Config = {
    turnstileSiteKey,
    cloudflaredIp, adminEmail, postalAddress: env.POSTAL_ADDRESS?.trim() ?? '',
    dataKey: key('DATA_KEY'), lookupKey: key('LOOKUP_KEY'), botBearerToken: secret('BOT_BEARER_TOKEN'),
    botHmacSecret: key('BOT_HMAC_SECRET'), turnstileSecretKey: secret('TURNSTILE_SECRET_KEY'),
    resendDailyLimit, resendApiKey, resendSuppressionReadToken, telegramBotToken, telegramChatId,
    accessAudience: required('ACCESS_AUDIENCE'), accessTeamDomain, smsEnabled,
    databasePath: env.DATABASE_PATH ?? '/data/neutonic.db', snapshotDirectory: env.SNAPSHOT_DIRECTORY ?? '/data/snapshots'
  };
  if (!/^[a-fA-F0-9]{64}$/.test(config.accessAudience)) throw new Error('Malformed ACCESS_AUDIENCE');
  if (smsEnabled) {
    const accountSid = required('TWILIO_ACCOUNT_SID');
    const authToken = required('TWILIO_AUTH_TOKEN');
    const from = required('TWILIO_FROM');
    if (!/^AC[a-fA-F0-9]{32}$/.test(accountSid) || !/^[a-fA-F0-9]{32}$/.test(authToken) || !/^\+[1-9]\d{7,14}$/.test(from)) throw new Error('Malformed Twilio configuration');
    config.twilio = { accountSid, authToken, from };
  }
  return config;
}
