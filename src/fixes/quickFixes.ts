import { proContent, QuickFix } from '../edition';

export type { QuickFix };

/** One-click quick fixes, keyed by rule ID. They are a Pro feature, so the free edition has none. */
export const quickFixes: Record<string, QuickFix> = proContent.quickFixes;
