import pino from 'pino';
import { config, isTest } from './config.js';

// Structured JSON logs: easy to search in Cloud Logging, Datadog, etc.
// Secrets are redacted even if someone logs a whole request by mistake.
export const logger = pino({
  level: isTest ? 'silent' : config.LOG_LEVEL,
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'password', 'apiToken', 'credentials', '*.password', '*.apiToken', '*.refreshToken', '*.accessToken'],
    censor: '[redacted]',
  },
  base: { service: 'flowmetric-api' },
});
