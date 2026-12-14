import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
export const validEnv = (): NodeJS.ProcessEnv => ({
  ADMIN_EMAIL: 'phill@example.test',
  DATA_KEY: 'ab'.repeat(32), LOOKUP_KEY: 'cd'.repeat(32), BOT_HMAC_SECRET: 'ef'.repeat(32),
  BOT_BEARER_TOKEN: 'b'.repeat(40), TURNSTILE_SECRET_KEY: 't'.repeat(40), RESEND_API_KEY: 're_' + 'r'.repeat(32),
  RESEND_SUPPRESSION_READ_TOKEN: 're_' + 's'.repeat(32), TELEGRAM_BOT_TOKEN: '123456:' + 'T'.repeat(35),
  TELEGRAM_CHAT_ID: '-1002220894500', ACCESS_AUDIENCE: 'a'.repeat(64), ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com'
});
describe('req 29 startup config', () => {
  it('loads valid keys; SMS defaults false without Twilio or backup secrets', () => {
    const config = loadConfig(validEnv());
    expect(config.smsEnabled).toBe(false); expect(config.twilio).toBeUndefined();
    expect(config.dataKey).toHaveLength(32); expect(config.lookupKey).toHaveLength(32);
  });
  for (const name of Object.keys(validEnv())) {
    it(`req 29 rejects missing ${name}`, () => { const env = validEnv(); delete env[name]; expect(() => loadConfig(env)).toThrow(name); });
    it(`req 29 rejects malformed ${name}`, () => { const env = validEnv(); env[name] = 'bad'; expect(() => loadConfig(env)).toThrow(name); });
  }
  it('req 1 rejects invalid SMS_ENABLED', () => { expect(() => loadConfig({ ...validEnv(), SMS_ENABLED: 'yes' })).toThrow('SMS_ENABLED'); });
  it('req 22 requires valid Twilio credentials only with SMS enabled', () => {
    expect(() => loadConfig({ ...validEnv(), SMS_ENABLED: 'true' })).toThrow('TWILIO_ACCOUNT_SID');
    const env = { ...validEnv(), SMS_ENABLED: 'true', TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32), TWILIO_AUTH_TOKEN: 'b'.repeat(32), TWILIO_FROM: '+18005550123' };
    expect(loadConfig(env).twilio?.from).toBe('+18005550123');
    expect(() => loadConfig({ ...env, TWILIO_FROM: 'local' })).toThrow('Twilio');
  });
});
