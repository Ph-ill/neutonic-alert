import {validEnv} from "./env.js"
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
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

it('loads a positive, configurable shared Resend budget', () => {
  expect(loadConfig(validEnv()).resendDailyLimit).toBe(100);
  expect(loadConfig({ ...validEnv(), RESEND_DAILY_LIMIT: '250' }).resendDailyLimit).toBe(250);
  for (const value of ['0', '-1', '1.5', 'bad', 'Infinity'])
    expect(() => loadConfig({ ...validEnv(), RESEND_DAILY_LIMIT: value })).toThrow('RESEND_DAILY_LIMIT');
});
