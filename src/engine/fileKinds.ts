/**
 * Which rules a file gets depends on what kind of file it is. Source code gets the JavaScript rules, and
 * configuration files get rules written for their own format, so a YAML key is never read as JavaScript.
 *
 * - `env`: `.env` files hold secrets on purpose and are normally gitignored, so flagging them is noise.
 * - `skip`: generated files such as lockfiles, which nobody edits by hand, and documents such as Markdown,
 *   where risky code is an example rather than something that runs.
 */
export type FileKind = 'code' | 'config' | 'github-workflow' | 'dockerfile' | 'terraform' | 'kubernetes' | 'env' | 'skip';

/** Kinds that the configuration rules handle instead of the JavaScript rules. */
export const CONFIG_KINDS: readonly FileKind[] = ['config', 'github-workflow', 'dockerfile', 'terraform', 'kubernetes'];

/**
 * Files a workspace scan reads: source code, HTML templates and components, plus the configuration formats
 * the config rules understand.
 */
export const WORKSPACE_SCAN_GLOB = '**/{*.js,*.jsx,*.ts,*.tsx,*.vue,*.svelte,*.html,*.htm,*.ejs,*.hbs,*.handlebars,*.mustache,*.pug,*.njk,*.liquid,*.twig,*.json,*.jsonc,*.yaml,*.yml,*.ini,*.cfg,*.toml,*.properties,*.tf,Dockerfile,Dockerfile.*,*.dockerfile,Containerfile,.npmrc,.pypirc}';

/**
 * HTML templates and single-file components. They're scanned as source code, so script blocks get the
 * JavaScript rules and the markup gets the template XSS rule.
 */
export const TEMPLATE_FILE = /\.(?:vue|svelte|html?|ejs|hbs|handlebars|mustache|pug|njk|liquid|twig)$/i;

const SCANNED_FILE = /(?:\.(?:js|jsx|ts|tsx|vue|svelte|html?|ejs|hbs|handlebars|mustache|pug|njk|liquid|twig|json|jsonc|ya?ml|ini|cfg|toml|properties|tf|dockerfile)|(?:^|[\\/])(?:Dockerfile(?:\.[^\\/]*)?|Containerfile|\.npmrc|\.pypirc))$/i;

const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock', 'poetry.lock', 'cargo.lock', 'gemfile.lock', '.terraform.lock.hcl']);

const DOCUMENT_EXTENSION = /\.(?:md|mdx|markdown|txt|text|rst|adoc|asciidoc|log)$/i;
const DOCUMENT_LANGUAGES = new Set(['markdown', 'mdx', 'restructuredtext', 'asciidoc', 'log', 'git-commit']);

const CONFIG_EXTENSION = /\.(?:json|jsonc|json5|ya?ml|ini|cfg|conf|toml|properties)$/i;
/** Package manager settings files, which often hold registry tokens. */
const CONFIG_NAMES = new Set(['.npmrc', '.yarnrc', '.yarnrc.yml', '.pypirc']);
const CONFIG_LANGUAGES = new Set(['json', 'jsonc', 'json5', 'yaml', 'ini', 'properties', 'toml']);
const KUBERNETES_MANIFEST = /^apiVersion\s*:/m;
const KUBERNETES_KIND = /^kind\s*:/m;

function baseName(path: string): string {
	return path.split(/[\\/]/).pop() ?? path;
}

/** Whether a workspace scan should read this file at all. */
export function isWorkspaceScanFile(path: string): boolean {
	return SCANNED_FILE.test(path) && !LOCKFILES.has(baseName(path).toLowerCase());
}

/**
 * Classifies a file from its path, falling back to the editor language for untitled files.
 * The text is only read to tell a Kubernetes manifest from any other YAML file.
 */
export function classifyFile(path: string, languageId: string, text: string): FileKind {
	const name = baseName(path);
	const lowerName = name.toLowerCase();
	// The language only counts for a name without an extension, so switching a .js file's language hides nothing.
	if (LOCKFILES.has(lowerName) || DOCUMENT_EXTENSION.test(name) || (!name.includes('.') && DOCUMENT_LANGUAGES.has(languageId))) {
		return 'skip';
	}
	if (lowerName === '.env' || lowerName.startsWith('.env.') || lowerName.endsWith('.env') || languageId === 'dotenv') {
		return 'env';
	}
	if (/(?:^|[\\/])\.github[\\/]workflows[\\/][^\\/]+\.ya?ml$/i.test(path) || languageId === 'github-actions-workflow') {
		return 'github-workflow';
	}
	if (/^(?:dockerfile(?:\..+)?|containerfile|.+\.dockerfile)$/i.test(name) || languageId === 'dockerfile') {
		return 'dockerfile';
	}
	if (/\.tf$/i.test(name) || languageId === 'terraform' || languageId === 'hcl') {
		return 'terraform';
	}
	const isYaml = /\.ya?ml$/i.test(name) || languageId === 'yaml';
	if (isYaml && KUBERNETES_MANIFEST.test(text) && KUBERNETES_KIND.test(text)) {
		return 'kubernetes';
	}
	if (CONFIG_EXTENSION.test(name) || CONFIG_NAMES.has(lowerName) || CONFIG_LANGUAGES.has(languageId)) {
		return 'config';
	}
	return 'code';
}
