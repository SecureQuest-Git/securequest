// src/rules/index.ts
import { proContent } from '../edition';
import { Rule } from './types';
import { hardcodedSecretsRule } from './hardcodedSecrets';
import { unsafeRegexRule } from './unsafeRegex';
import { insecureCryptoRule } from './insecureCrypto';
import { dangerousEvalRule } from './dangerousEval';
import { xssSinkRule } from './xssSink';

/** The free rules. They are open source and run for everyone. */
export const coreRules: Rule[] = [hardcodedSecretsRule, unsafeRegexRule, insecureCryptoRule, dangerousEvalRule, xssSinkRule];

/** Every rule this build has: the core rules, then the Pro rules when the Pro module is present. */
export const rules: Rule[] = [...coreRules, ...proContent.rules];
