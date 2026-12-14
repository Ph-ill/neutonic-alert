export const validEnv = (): NodeJS.ProcessEnv => ({
  ADMIN_EMAIL: 'phill@example.test',
  DATA_KEY: 'ab'.repeat(32),
  LOOKUP_KEY: 'cd'.repeat(32),
  BOT_HMAC_SECRET: 'ef'.repeat(32),
  BOT_BEARER_TOKEN: 'b'.repeat(40),
  TURNSTILE_SECRET_KEY: 't'.repeat(40),
  RESEND_API_KEY: 're_' + 'r'.repeat(32),
  RESEND_SUPPRESSION_READ_TOKEN: 're_' + 's'.repeat(32),
  TELEGRAM_BOT_TOKEN: '123456:' + 'T'.repeat(35),
  TELEGRAM_CHAT_ID: '-1002220894500',
  ACCESS_AUDIENCE: 'a'.repeat(64),
  ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com',
});
