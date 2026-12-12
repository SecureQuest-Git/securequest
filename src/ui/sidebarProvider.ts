import * as vscode from 'vscode';
import { badgeDefinitions } from '../gamification/badges';
import { LicenseStore } from '../licensing/license';
import { FREE_DAILY_SUGGESTION_LIMIT, UsageStore } from '../licensing/usage';
import { XP_PER_LEVEL, StateStore } from '../state/store';
import { challengeDefinitions } from '../gamification/challenges';
import { computeSkillScore, SkillScore, weakestCategory } from '../gamification/skillScore';
import { FLAME_ICON, StreakView, streakView } from '../gamification/streak';
import { getTheme, themeCssVariables, themes } from './themes';
import { getPet, PET_STATE_KEY, petPreviewDataUri, pets, PETS_ENABLED_STATE_KEY } from './pets';

export const THEME_STATE_KEY = 'be.theme';
/** Whether the Quest Log shows every Skill Score category, kept so a redraw does not close the list. */
export const SKILL_SCORES_OPEN_STATE_KEY = 'be.skillScoresOpen';
export const TOGGLE_SKILL_SCORES_COMMAND = 'be.toggleSkillScores';

export class QuestLogProvider implements vscode.WebviewViewProvider {
	private view: vscode.WebviewView | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly stateStore: StateStore,
		private readonly licenseStore?: LicenseStore,
		private readonly usageStore?: UsageStore
	) {}

	resolveWebviewView(webviewView: vscode.WebviewView): void {
		this.view = webviewView;
		webviewView.webview.options = {
			enableScripts: false,
			enableCommandUris: ['be.toggleProfessionalView', TOGGLE_SKILL_SCORES_COMMAND],
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		// Hiding the view destroys its webview, and writing to a destroyed webview throws.
		webviewView.onDidDispose(() => {
			if (this.view === webviewView) {
				this.view = undefined;
			}
		});
		this.render();
	}

	refresh(): void {
		this.render();
	}

	/** Opens or closes the full Skill Score list, and remembers the choice across redraws and restarts. */
	async toggleSkillScores(): Promise<void> {
		const open = this.context.globalState.get<boolean>(SKILL_SCORES_OPEN_STATE_KEY, false);
		await this.context.globalState.update(SKILL_SCORES_OPEN_STATE_KEY, !open);
		this.render();
	}

	private render(): void {
		if (!this.view) {
			return;
		}
		const fontUri = this.view.webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'media', 'fonts', 'PressStart2P-Regular.ttf')
		);
		this.view.webview.html = this.getHtml(fontUri);
	}

	private getHtml(fontUri: vscode.Uri): string {
		const state = this.stateStore.getState();
		const xpIntoLevel = state.xp % XP_PER_LEVEL;
		const segments = 10;
		const filledSegments = Math.round((xpIntoLevel / XP_PER_LEVEL) * segments);
		const tier = this.licenseStore?.getTier?.() ?? 'free';
		const theme = getTheme(this.context.globalState.get<string>(THEME_STATE_KEY, 'default'), tier === 'paid');
		const tierLine = tier === 'paid'
			? 'PRO — Unlimited suggestions'
			: `FREE — ${this.usageStore?.getShownToday?.() ?? 0}/${FREE_DAILY_SUGGESTION_LIMIT} suggestions today`;

		const barHtml = Array.from({ length: segments }, (_, index) =>
			`<div class="seg ${index < filledSegments ? 'filled' : ''}"></div>`
		).join('');

		const badgesHtml = badgeDefinitions.map((badge) => {
			const unlocked = state.badges.includes(badge.id);
			const color = unlocked ? badge.color : 'var(--theme-highlight)';
			const opacity = unlocked ? 1 : 0.45;
			return `
				<div class="badge ${unlocked ? 'unlocked' : 'locked'}" style="color: ${color}; opacity: ${opacity};" title="${escapeHtml(badge.description)}">
					${renderPixelIcon(badge.icon, 18)}
          <span>${escapeHtml(badge.name)}${badge.proOnly && tier !== 'paid' ? ' [PRO]' : ''}</span>
        </div>`;
		}).join('');
		const skillScoresOpen = this.context.globalState?.get<boolean>(SKILL_SCORES_OPEN_STATE_KEY, false) ?? false;
		const streak = streakView(state);
		const streakHtml = renderStreak(streak);
		const streakHint = streak.status === 'at-risk' ? '<div class="streak-hint">FIX ONE TODAY TO KEEP YOUR STREAK</div>' : '';
		const skillHtml = renderSkillScore(computeSkillScore(state), tier === 'paid', skillScoresOpen);
		const questsHtml = state.dailyQuests.map((quest) => {
			const pips = Array.from({ length: quest.target }, (_, index) =>
				`<span class="pip ${index < quest.progress ? 'filled' : ''}"></span>`
			).join('');
			return `
				<div class="quest ${quest.completed ? 'completed' : ''}">
					<div class="quest-label">${quest.completed ? '&#10003; ' : ''}${escapeHtml(quest.label)}</div>
					<div class="quest-pips">${pips}</div>
				</div>`;
		}).join('');
		return /* html */ `<!DOCTYPE html>
<html><head><style>
	:root { ${themeCssVariables(theme)} }
  @font-face { font-family: 'PressStart2P'; src: url('${fontUri}') format('truetype'); }
  body {
		background: var(--theme-background);
		color: var(--theme-text);
    font-family: 'PressStart2P', monospace;
    font-size: 0.65em;
    padding: 12px;
    line-height: 1.8;
  }
	.level-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
	.level { color: var(--theme-accent); }
	.streak { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
	.streak svg { shape-rendering: crispEdges; }
	.streak svg rect { fill: currentColor; }
	.streak.active { color: #FF8C1A; }
	.streak.at-risk { color: #FF8C1A; opacity: 0.55; }
	.streak.none { color: var(--theme-highlight); opacity: 0.45; }
	.streak-hint { font-size: 0.75em; color: var(--theme-highlight); margin-bottom: 8px; }
	.tier { margin: 8px 0 12px; color: var(--theme-highlight); font-size: 0.75em; }
	.tier.pro { color: var(--theme-accent); }
  .bar { display: flex; gap: 2px; margin: 10px 0; }
	.seg { width: 16px; height: 12px; background: var(--theme-empty-segment); border: 1px solid var(--theme-background); }
	.seg.filled { background: var(--theme-text); }
  .fixed { margin: 10px 0; }
	.dashboard-button {
		display: inline-block;
		margin: 2px 0 8px;
		padding: 8px;
		border: 1px solid var(--theme-accent);
		color: var(--theme-accent);
		font-size: 0.85em;
		text-decoration: none;
	}
	.dashboard-button:hover { background: var(--theme-accent); color: var(--theme-background); }
	.badges h4 { color: var(--theme-accent); margin: 14px 0 8px; }
	.badge { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
	.badge svg { shape-rendering: crispEdges; }
	.badge svg rect { fill: currentColor; }
  .badge span { font-size: 0.9em; }
	.quests h4 { color: var(--theme-accent); margin: 14px 0 8px; }
	.quest { margin-bottom: 10px; }
	.quest-label { font-size: 0.75em; margin-bottom: 4px; }
	.quest.completed .quest-label { color: var(--theme-text); }
	.quest-pips { display: flex; gap: 3px; }
	.pip { width: 10px; height: 10px; background: var(--theme-empty-segment); border: 1px solid var(--theme-background); }
	.pip.filled { background: var(--theme-text); }
	.skill h4 { color: var(--theme-accent); margin: 14px 0 8px; }
	.skill-row { margin-bottom: 8px; }
	.skill-label { font-size: 0.75em; margin-bottom: 4px; }
	.skill-row .bar { margin: 0; }
	.skill-row .seg { width: 10px; height: 10px; }
	.skill-note { font-size: 0.7em; color: var(--theme-highlight); margin-bottom: 8px; }
	.skill-tip { font-size: 0.75em; margin-bottom: 8px; }
	.skill-toggle {
		display: inline-block;
		text-decoration: none;
		margin-bottom: 10px;
		padding: 6px 8px;
		border: 1px solid var(--theme-accent);
		color: var(--theme-accent);
		font-size: 0.75em;
	}
	.skill-toggle:hover { background: var(--theme-accent); color: var(--theme-background); }
</style></head>
<body>
  <div class="level-row">
    <div class="level">LEVEL ${state.level}</div>
    ${streakHtml}
  </div>
  ${streakHint}
  <div class="tier ${tier === 'paid' ? 'pro' : ''}">${tierLine}</div>
  ${tier === 'paid' ? '<a class="dashboard-button" href="command:be.toggleProfessionalView">PROFESSIONAL DASHBOARD</a>' : ''}
  <div class="bar">${barHtml}</div>
  <div>${xpIntoLevel} / ${XP_PER_LEVEL} XP</div>
  <div class="fixed">FIXED: ${state.vulnerabilitiesFixed}</div>
  ${skillHtml}
  <div class="badges">
    <h4>BADGES</h4>
    ${badgesHtml}
  </div>
	<div class="quests">
		<h4>DAILY QUESTS</h4>
		${questsHtml}
	</div>
</body></html>`;
	}
}

export class ChallengesViewProvider implements vscode.WebviewViewProvider {
	private view: vscode.WebviewView | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly stateStore: StateStore,
		private readonly licenseStore?: LicenseStore
	) {}

	resolveWebviewView(webviewView: vscode.WebviewView): void {
		this.view = webviewView;
		webviewView.webview.options = {
			enableScripts: false,
			enableCommandUris: ['be.upgrade', 'be.startChallenge', 'be.reviewChallenge'],
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		// Hiding the view destroys its webview, and writing to a destroyed webview throws.
		webviewView.onDidDispose(() => {
			if (this.view === webviewView) {
				this.view = undefined;
			}
		});
		this.render();
	}

	refresh(): void {
		this.render();
	}

	private render(): void {
		if (!this.view) {
			return;
		}
		const fontUri = this.view.webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'media', 'fonts', 'PressStart2P-Regular.ttf')
		);
		const state = this.stateStore.getState();
		const tier = this.licenseStore?.getTier?.() ?? 'free';
		const theme = getTheme(this.context.globalState.get<string>(THEME_STATE_KEY, 'default'), tier === 'paid');
		const completedChallenges = new Set(state.completedChallengeIds ?? []);
		const commandUri = (command: string, challengeId: string) => `command:${command}?${encodeURIComponent(JSON.stringify([challengeId]))}`;
		const challengesHtml = challengeDefinitions.map((challenge) => {
			const title = escapeHtml(challenge.title);
			if (completedChallenges.has(challenge.id)) {
				// Reviewing your own finished missions stays free; replaying one is a mission, so it needs Pro.
				const replay = tier === 'paid' ? ` <a href="${commandUri('be.startChallenge', challenge.id)}">[REPLAY]</a>` : '';
				return `<div class="challenge completed"><span>[DONE]</span> ${title}<div class="actions"><a href="${commandUri('be.reviewChallenge', challenge.id)}">[REVIEW]</a>${replay}</div></div>`;
			}
			if (tier !== 'paid') {
				return `<div class="challenge locked"><span>[LOCKED]</span> ${title}</div>`;
			}
			return `<div class="challenge available"><a href="${commandUri('be.startChallenge', challenge.id)}">[START]</a> ${title}</div>`;
		}).join('');
		const doneCount = challengeDefinitions.filter((challenge) => completedChallenges.has(challenge.id)).length;
		// The open-source build has no missions: they ship with the Pro module.
		const summaryHtml = challengeDefinitions.length === 0
			? '<p class="note">Challenge missions come with SecureQuest Pro in the Marketplace build.</p>'
			: `<p class="summary">${doneCount}/${challengeDefinitions.length} MISSIONS DONE</p>
		<p class="note">Missions never reset. Daily quests in the Quest Log refresh each day.</p>`;
		const upgradeHtml = tier === 'paid'
			? ''
			: '<a class="upgrade-button" href="command:be.upgrade">UPGRADE TO PRO</a>';

		this.view.webview.html = /* html */ `<!DOCTYPE html>
<html><head><style>
	:root { ${themeCssVariables(theme)} }
	@font-face { font-family: 'PressStart2P'; src: url('${fontUri}') format('truetype'); }
	body {
		background: var(--theme-background);
		color: var(--theme-text);
		font-family: 'PressStart2P', monospace;
		font-size: 0.65em;
		padding: 12px;
		line-height: 1.8;
	}
	.challenge { font-size: 0.95em; margin-bottom: 12px; line-height: 1.7; }
	.challenge.locked { color: var(--theme-highlight); opacity: 0.65; }
	.challenge.completed { color: var(--theme-text); }
	.challenge.available a, .challenge .actions a { color: var(--theme-accent); }
	.challenge .actions { margin-top: 2px; }
	.summary { margin: 0 0 4px; color: var(--theme-accent); }
	.note { margin: 0 0 14px; font-family: var(--vscode-font-family, sans-serif); font-size: 1.4em; line-height: 1.4; opacity: 0.8; }
	.upgrade-button {
		display: inline-block;
		margin-top: 8px;
		padding: 10px;
		border: 1px solid var(--theme-accent);
		color: var(--theme-accent);
		text-decoration: none;
	}
	.upgrade-button:hover { background: var(--theme-accent); color: var(--theme-background); }
</style></head>
<body>${summaryHtml}${challengesHtml}${upgradeHtml}</body></html>`;
	}
}

export class ThemesViewProvider implements vscode.WebviewViewProvider {
	private view: vscode.WebviewView | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly licenseStore?: LicenseStore
	) {}

	resolveWebviewView(webviewView: vscode.WebviewView): void {
		this.view = webviewView;
		webviewView.webview.options = {
			enableScripts: false,
			enableCommandUris: ['be.nextTheme', 'be.nextPet', 'be.togglePets'],
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
		};
		webviewView.onDidDispose(() => {
			if (this.view === webviewView) {
				this.view = undefined;
			}
		});
		this.render();
	}

	refresh(): void {
		this.render();
	}

	private render(): void {
		if (!this.view) {
			return;
		}
		const fontUri = this.view.webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'media', 'fonts', 'PressStart2P-Regular.ttf')
		);
		const isPaid = this.licenseStore?.getTier?.() === 'paid';
		const theme = getTheme(this.context.globalState.get<string>(THEME_STATE_KEY, 'default'), isPaid);
		const buttonLabel = isPaid ? 'NEXT THEME' : `UNLOCK ${themes.length - 1} MORE`;
		const pet = getPet(this.context.globalState.get<string>(PET_STATE_KEY, pets[0].id), isPaid);
		const petsOn = this.context.globalState.get<boolean>(PETS_ENABLED_STATE_KEY, true);
		const petButtonLabel = isPaid ? 'NEXT BUDDY' : `UNLOCK ${pets.length - 1} MORE`;

		this.view.webview.html = /* html */ `<!DOCTYPE html>
<html><head><style>
	:root { ${themeCssVariables(theme)} }
	@font-face { font-family: 'PressStart2P'; src: url('${fontUri}') format('truetype'); }
	body {
		background: var(--theme-background);
		color: var(--theme-text);
		font-family: 'PressStart2P', monospace;
		font-size: 0.65em;
		padding: 12px;
		line-height: 1.8;
	}
	h4 { color: var(--theme-accent); margin: 0 0 8px; }
	h4.pets-heading { margin-top: 18px; }
	.current { margin-bottom: 10px; }
	.pet { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
	.pet img { image-rendering: pixelated; }
	.pet.off img { filter: grayscale(1); opacity: 0.5; }
	.hint { color: var(--theme-highlight); font-size: 0.8em; margin-bottom: 10px; }
	.buttons { display: flex; flex-wrap: wrap; gap: 8px; }
	.theme-button {
		display: inline-block;
		padding: 8px;
		border: 1px solid var(--theme-accent);
		color: var(--theme-accent);
		text-decoration: none;
	}
	.theme-button:hover { background: var(--theme-accent); color: var(--theme-background); }
</style></head>
<body>
	<h4>THEME</h4>
	<div class="current">${escapeHtml(theme.name)}</div>
	<a class="theme-button" href="command:be.nextTheme">${buttonLabel}</a>
	<h4 class="pets-heading">BUG BUDDIES</h4>
	<div class="pet ${petsOn ? '' : 'off'}">
		<img src="${petPreviewDataUri(pet)}" width="28" height="20" alt="" />
		<span>${escapeHtml(pet.name)}</span>
	</div>
	<div class="hint">${petsOn ? 'Walks over unsafe code. Naps when the file is clean.' : 'Bug Buddies are off.'}</div>
	<div class="buttons">
		<a class="theme-button" href="command:be.togglePets">BUDDIES: ${petsOn ? 'ON' : 'OFF'}</a>
		<a class="theme-button" href="command:be.nextPet">${petButtonLabel}</a>
	</div>
</body></html>`;
	}
}

function renderPixelIcon(icon: string[], size: number): string {
	const pixels = icon.flatMap((row, y) => [...row].flatMap((pixel, x) =>
		pixel === '1' ? `<rect x="${x}" y="${y}" width="1" height="1" />` : []
	));
	return `<svg viewBox="0 0 8 8" width="${size}" height="${size}" aria-hidden="true">${pixels.join('')}</svg>`;
}

/**
 * The Skill Score section: the overall score, the weakest category, and a button that shows one segment bar per OWASP
 * category. Scriptless, like the rest: the button is a command link, and the extension remembers whether it is open.
 */
function renderSkillScore(skill: SkillScore, isPro: boolean, open: boolean): string {
	if (skill.categories.length === 0) {
		return '';
	}
	const missionsLocked = !isPro && skill.categories.some((category) => category.missionsTotal > 0);
	const rows = skill.categories.map((category) => {
		const parts: string[] = [];
		if (category.missionsTotal > 0) {
			parts.push(missionsLocked
				? `missions [PRO]`
				: `${category.missionsCompleted} of ${category.missionsTotal} missions`);
		}
		parts.push(`${category.fixes} ${category.fixes === 1 ? 'fix' : 'fixes'}`);
		const filled = Math.round(category.score / 10);
		const segments = Array.from({ length: 10 }, (_, index) => `<div class="seg ${index < filled ? 'filled' : ''}"></div>`).join('');
		return `
		<div class="skill-row" title="${escapeHtml(`${category.category}: ${category.score}/100, ${parts.join(', ')}`)}">
			<div class="skill-label">${escapeHtml(`${category.code} ${category.shortName.toUpperCase()}`)}</div>
			<div class="bar">${segments}</div>
		</div>`;
	}).join('');
	const note = missionsLocked
		? '<div class="skill-note">MISSIONS [PRO]: UP TO 60 MORE PER CATEGORY</div>'
		: '';
	const weakest = weakestCategory(skill);
	const tip = weakest
		? `WEAKEST: ${escapeHtml(`${weakest.code} ${weakest.shortName.toUpperCase()}`)}`
		: 'EVERY CATEGORY MAXED';
	return `
	<div class="skill">
		<h4>SKILL SCORE ${skill.overall} / 100</h4>
		<div class="skill-tip">${tip}</div>
		<a class="skill-toggle" href="command:${TOGGLE_SKILL_SCORES_COMMAND}">${open ? 'HIDE SCORES' : 'SEE ALL SCORES'}</a>
		${open ? `<div class="skill-all">${note}${rows}</div>` : ''}
	</div>`;
}

/**
 * The streak: a flame and the number of days. Lit once today counts, dimmed while one fix today would keep it going,
 * grey with no streak running.
 */
function renderStreak(streak: StreakView): string {
	const days = `${streak.days} ${streak.days === 1 ? 'DAY' : 'DAYS'}`;
	const tooltip = {
		'active': `${streak.days}-day streak. Today counts. Best: ${streak.best}.`,
		'at-risk': `${streak.days}-day streak. Fix a finding or solve a mission today to keep it. Best: ${streak.best}.`,
		'none': `No streak. Fix a finding or solve a mission to start one. Best: ${streak.best}.`,
	}[streak.status];
	return `<div class="streak ${streak.status}" title="${escapeHtml(tooltip)}">${renderPixelIcon(FLAME_ICON, 14)}<span>${days}</span></div>`;
}

function escapeHtml(text: string): string {
	const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
	return text.replace(/[&<>"']/g, (character) => map[character]);
}
