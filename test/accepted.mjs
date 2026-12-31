import { consentWording, recordConsent } from '../host/consent.mjs';

export function accepted(home) {
  recordConsent({ version: consentWording().version, by: 'terminal', home });
  return home;
}
