# SecureQuest (open-source core)

SecureQuest is a security code scanner and secure coding trainer for VS Code. It scans JavaScript and
TypeScript, including scripts in HTML, Vue and Svelte files, explains why each finding is risky, and rewards
verified fixes with XP, quests and badges.

This repository is the **open-source core** of SecureQuest, licensed under the [Apache License 2.0](LICENSE).
It contains the scanning engine, the five free rules, the game layer (XP, levels, streaks, daily quests, badges,
the Security Skill Score, Bug Buddies and themes), the free-tier limits and the license check.

**SecureQuest Pro** is not in this repository. Its OWASP Top 10 and configuration file checks, challenge
missions, AI explanations and rewrites, one-click fixes, team rules and professional dashboard are
proprietary and ship only in the SecureQuest build on the
[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=SecureQuest.securequest-vscode).
Buying Pro there is how the project is funded.

## What the free rules find

- Hardcoded secrets, including recognizable AWS, GitHub, Stripe, Slack, Google, GitLab and npm keys, and private keys
- Unsafe regular expressions (catastrophic backtracking)
- Insecure hashes (MD5, SHA-1)
- Dangerous evaluation (`eval`, `new Function`, string timers)
- XSS sinks (`innerHTML`, `document.write`, `dangerouslySetInnerHTML` and similar)

## Building from source

```sh
npm install
npm run compile
npm test
```

Press F5 in VS Code to start an Extension Development Host. A build of this repository runs as the free
edition: Pro commands explain that they need the Marketplace build, and a Pro license key can't unlock
anything here.

## How the core and Pro fit together

`src/edition.ts` loads the Pro module from `src/pro` when that folder exists, and runs as the free edition
when it doesn't. Pro adds rules, challenge missions and quick fixes through `src/pro/content.ts`, and its
commands and views through `src/pro/features.ts`. The interfaces it implements (`ProContent`, `ProHost`,
`ProFeatures`) are all in `src/edition.ts`, so changes to the core can be tested here without the Pro code.

## Contributing

Bug reports, false positive reports and pull requests for the core are welcome. Please:

- add a positive and a negative test case to `src/test/coreRules.test.ts` for any rule change,
- run `npm test` before opening a pull request,
- report security vulnerabilities privately to support@securequest.dev rather than in a public issue.

By submitting a contribution you agree that it is licensed under the Apache License 2.0, as section 5 of the
license describes.

## Trademark

The Apache License does not grant rights to the SecureQuest name or logo (section 6). Forks are welcome, but
please give them a different name and icon.
