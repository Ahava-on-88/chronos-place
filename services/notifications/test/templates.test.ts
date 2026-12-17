import { DEFAULT_NOTIFICATION_POLICY } from '@chronos/privacy-harness';
import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '../src/templates.js';

describe('notification templates', () => {
  it('only uses the approved generic texts (spec 9, CLAUDE.md rule 3)', () => {
    for (const template of Object.values(TEMPLATES)) {
      expect(DEFAULT_NOTIFICATION_POLICY.allowedTexts).toContain(template.title);
      expect(DEFAULT_NOTIFICATION_POLICY.allowedTexts).toContain(template.body);
    }
  });

  it('has no placeholders that could carry member data', () => {
    for (const template of Object.values(TEMPLATES)) {
      expect(`${template.title} ${template.body}`).not.toMatch(/[{}$%<>]/);
    }
  });
});
