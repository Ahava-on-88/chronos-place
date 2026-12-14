/**
 * Runs in the browser before any of the app's code (Next.js client instrumentation).
 *
 * Zod 4 checks once whether `new Function` works, to pick a faster parser. Our CSP has no
 * 'unsafe-eval', so the check fails safely, but the browser still reports it as a CSP violation
 * (`script-src eval`). Jitless mode skips the check and parses without generated code. Zod reads
 * this when schemas are built, so it is set here, before any module that defines one loads.
 */
import { config } from 'zod/v4/core';

config({ jitless: true });
