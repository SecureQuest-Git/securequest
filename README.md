<div align="center">

<img src="media/icon.png" alt="SecureQuest logo" width="96" height="96">

# SecureQuest

**The open-source core of a security code scanner that teaches you secure coding as you fix.**

[Website](https://securequest.dev) · [Quick start](#quick-start) · [What it finds](#what-the-free-rules-find) · [Open source vs Pro](#open-source-vs-pro) · [Build from source](#build-from-source) · [Contributing](#contributing) · [FAQ](#faq)

[![Website](https://img.shields.io/badge/website-securequest.dev-6c5ce7)](https://securequest.dev)
[![License](https://img.shields.io/badge/license-Apache%202.0-3b82f6)](LICENSE)
[![VS Code](https://img.shields.io/badge/VS%20Code-1.90%2B-007ACC?logo=visualstudiocode&logoColor=white)](https://code.visualstudio.com/)
[![Languages](https://img.shields.io/badge/scans-JavaScript%20%7C%20TypeScript-f7df1e)](#what-the-free-rules-find)
[![OWASP](https://img.shields.io/badge/OWASP-Top%2010%3A2025-000000)](#what-the-free-rules-find)
[![Pull requests](https://img.shields.io/badge/pull%20requests-welcome-2ecc71)](#contributing)

</div>

---

SecureQuest is a VS Code extension that flags risky JavaScript and TypeScript on the line as you work, explains why
it's risky, and rewards verified fixes with XP, quests and badges.

<p align="center">
  <img src="img/fix-xp-buddy.gif" alt="A weak MD5 hash with a pixel cat walking on it is changed to SHA-256 and saved. A popup reads plus 10 XP, Fixed: Weak hash, and the cat falls asleep on the clean file" width="820">
  <br>
  <em>Fix it, save it, collect the XP. All of this is in the open-source core.</em>
</p>

This repository is its **open-source core**, under the [Apache License 2.0](LICENSE): the scanning engine, the five
free rules, the game layer and the license check. SecureQuest Pro is proprietary and
[isn't included here](#open-source-vs-pro).

<p align="center">
  <img src="img/free-version.png" alt="The open-source build in VS Code: the sidebar reads Free, 5 core rules, and a hardcoded key and a weak hash are flagged in the code" width="820">
  <br>
  <em>The free version, built from this repository.</em>
</p>

<p align="center">
  <img src="https://securequest.dev/img/shot-finding.png?v=5" alt="VS Code with SecureQuest warnings on a hardcoded key, a SQL query and a weak hash, next to the Quest Log sidebar" width="820">
  <br>
  <em>The full SecureQuest build with Pro active. The SQL check, missions, AI help and one-click fix are Pro features.</em>
</p>

## Quick start

**To use SecureQuest,** download `securequest.vsix` from [securequest.dev](https://securequest.dev/#install), then run this
from the folder you saved it to:

```sh
code --install-extension securequest.vsix
```

Open a JavaScript or TypeScript file and it's scanned straight away. The free tier needs no account or license key.

**To work on the code,** see [Build from source](#build-from-source).

## How it works

1. **Scan.** Files are scanned on your machine when you open, edit or save them.
2. **Learn.** Each warning says what's risky and why.
3. **Fix and level up.** Change the code and save. The file is scanned again, and a verified fix earns XP.

```diff
// login.js
- crypto.createHash('md5')
+ crypto.createHash('sha256')
```

## What the free rules find

| Rule | What it flags | Source |
| --- | --- | --- |
| Hardcoded secrets | Passwords, tokens and API keys in code, including recognizable AWS, GitHub, Stripe, Slack, Google, GitLab and npm keys, and private keys | [`hardcodedSecrets.ts`](src/rules/hardcodedSecrets.ts) |
| Unsafe regular expressions | Patterns open to catastrophic backtracking, such as `(a+)+$` | [`unsafeRegex.ts`](src/rules/unsafeRegex.ts) |
| Weak hashes | MD5 and SHA-1 | [`insecureCrypto.ts`](src/rules/insecureCrypto.ts) |
| Dynamic code execution | `eval`, `new Function` and string timers | [`dangerousEval.ts`](src/rules/dangerousEval.ts) |
| XSS sinks | `innerHTML`, `document.write`, `dangerouslySetInnerHTML` and similar | [`xssSink.ts`](src/rules/xssSink.ts) |

They also run on scripts in HTML, Vue and Svelte files. Common disguises are still caught: `window['ev' + 'al'](input)`
is flagged just like `eval(input)`.

> [!NOTE]
> These are pattern-based checks. They can miss real issues and flag safe code, and they don't replace a security review.

To silence a false positive, use the **Ignore this finding** quick fix, or add `// securequest-ignore` on the line or the
line above. In HTML the quick fix inserts `<!-- securequest-ignore -->` instead.

## The game layer

- **XP, levels and streaks** for fixes that hold up when the file is scanned again
- **Daily quests and badges**
- **Security Skill Score** out of 100 across the OWASP Top 10:2025, pointing out your weakest category
- **Bug Buddies**, pixel pets that walk over unsafe code, and retro themes

XP is hard to fake. Silencing a warning, renaming a secret or emptying a file earns nothing, each flagged line pays once,
and fixes earn up to 300 XP a day.

## Open source vs Pro

| | This repository | SecureQuest Pro |
| --- | --- | --- |
| **License** | Apache 2.0 | Proprietary |
| **Rules** | 5 core rules | 52 rules: the core rules, plus checks mapped to the OWASP Top 10:2025 |
| **Request-input tracking** | The engine (`src/engine/taint.ts`) | The rules that use it, such as SQL injection and path traversal |
| **Configuration files** | | Secrets, `package.json`, GitHub Actions, Dockerfiles, Terraform, Kubernetes |
| **Learning** | Explanation with every warning | 53 challenge missions (one for every rule), AI explanations and secure rewrite suggestions |
| **Tools** | Ignore quick fix | One-click fixes, team rules, professional dashboard, Markdown and CSV reports |

The download on [securequest.dev](https://securequest.dev/#install) includes both, and Pro features unlock with a license
key. Buying Pro is how the project is funded: [see pricing](https://securequest.dev/#pricing).

A build of this repository always runs as the free edition. Pro commands explain that they need the full build, and a
license key can't unlock anything here.

## Build from source

You need [VS Code](https://code.visualstudio.com/) 1.90 or newer, and Node.js with npm. We test with Node.js 24.

```sh
git clone https://github.com/SecureQuest-Git/securequest.git
cd securequest
npm install
npm run compile
npm test
```

`npm test` compiles, lints, then runs the tests in a copy of VS Code that it downloads the first time.

To try your changes, open the folder in VS Code and press **F5**. That starts a second VS Code window, the Extension
Development Host, with your build running.

## Project layout

| Folder | What's in it |
| --- | --- |
| [`src/engine/`](src/engine) | The scanner: analyzing a file, undoing disguises, following request input, telling file types apart |
| [`src/rules/`](src/rules) | The five free rules, their labels and OWASP categories |
| [`src/gamification/`](src/gamification) | Quests, badges, streaks, Skill Score, and deciding whether a fix is real |
| [`src/state/`](src/state) | Saved progress, kept safe across several VS Code windows |
| [`src/licensing/`](src/licensing) | License check and Pro gate |
| [`src/ui/`](src/ui) | Sidebar, themes and Bug Buddies |
| [`src/commands/`](src/commands), [`src/fixes/`](src/fixes) | Commands and quick fixes |
| [`src/test/`](src/test) | Tests |

### How the core and Pro fit together

[`src/edition.ts`](src/edition.ts) loads the Pro module from `src/pro` when that folder exists, and runs as the free
edition when it doesn't. Pro adds rules, missions and quick fixes through `src/pro/content.ts`, and commands and views
through `src/pro/features.ts`. The interfaces it implements (`ProContent`, `ProHost`, `ProFeatures`) are all in
`src/edition.ts`, so changes to the core can be tested here without the Pro code.

## Contributing

Bug reports, false positive reports and pull requests for the core are welcome.
[Open an issue](https://github.com/SecureQuest-Git/securequest/issues) to report a problem or suggest a rule.

**To add or change a rule:**

1. Add or edit its file in `src/rules/`. [`insecureCrypto.ts`](src/rules/insecureCrypto.ts) is a short example.
2. For a new rule, add it to `coreRules` in [`src/rules/index.ts`](src/rules/index.ts) and name it in
   [`src/rules/labels.ts`](src/rules/labels.ts).
3. Add at least one case that should be flagged and one that shouldn't to
   [`src/test/coreRules.test.ts`](src/test/coreRules.test.ts).
4. Run `npm test` before opening a pull request.

This repository is published from a private one that also holds Pro, so accepted pull requests are applied there and
published here with the next update. You stay the author of the commit that brings your change in, and we close your
pull request with a link to it.

Contributions are licensed under the Apache License 2.0, and you keep the copyright. No CLA is needed. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the details.

## Security

Found a vulnerability in SecureQuest itself? Please email [support@securequest.dev](mailto:support@securequest.dev)
instead of opening a public issue, and give us a reasonable chance to fix it before you make it public.

## Privacy

Your code is scanned on your machine, and there's no analytics or tracking. If you enter a Pro license key, it's sent to
Gumroad to check your subscription. The optional AI features are Pro only, and ask before sending any code. Full details
are in the [Privacy Policy](https://securequest.dev/privacy.html).

## FAQ

**Is SecureQuest open source?**
The core in this repository is. SecureQuest Pro isn't.

**Why didn't XP appear after I fixed something?**
Fixes are recorded when you save the file.

**Can I use this code in my own project?**
Yes, under the [Apache License 2.0](LICENSE). Please don't use the SecureQuest name or logo.

**Where do I get help?**
[Open an issue](https://github.com/SecureQuest-Git/securequest/issues), or email
[support@securequest.dev](mailto:support@securequest.dev) about Pro, billing or license keys.

## License

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for copyright details.

The license does not grant rights to the SecureQuest name or logo (section 6). Forks are welcome, but please give them a
different name and icon.

SecureQuest is not affiliated with or endorsed by the OWASP Foundation.
