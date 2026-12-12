import { rules as allRules } from '../rules';
import { OWASP } from '../rules/owasp';
import { Rule } from '../rules/types';
import { Challenge, challengeDefinitions } from './challenges';

/** The most a category's missions can add. Missions weigh most because each one checks that the fix is real. */
export const MISSION_POINTS = 60;
/** The most a category's real fixes can add. */
export const FIX_POINTS = 40;
/** About this many fixes in one category fills its fix share. More of the same adds nothing. */
export const FIXES_TO_FILL = 10;

const SHORT_NAMES: Record<string, string> = {
	A01: 'Access Control',
	A02: 'Misconfiguration',
	A03: 'Supply Chain',
	A04: 'Cryptography',
	A05: 'Injection',
	A06: 'Insecure Design',
	A07: 'Authentication',
	A08: 'Integrity',
	A09: 'Logging',
	A10: 'Exceptions',
};

export interface CategoryScore {
	/** The full OWASP name, such as "A05:2025 Injection". */
	category: string;
	/** "A05". */
	code: string;
	shortName: string;
	/** 0 to 100. */
	score: number;
	missionsCompleted: number;
	missionsTotal: number;
	fixes: number;
}

export interface SkillScore {
	/** 0 to 100: the average of every category shown, so an untouched category pulls it down. */
	overall: number;
	categories: CategoryScore[];
}

export interface SkillScoreInput {
	fixedByRule: Record<string, number>;
	completedChallengeIds?: string[];
}

/**
 * The category to work on next: the lowest score, ties going to the first in OWASP order.
 * Undefined when there is nothing to score, or every category is full.
 */
export function weakestCategory(skill: SkillScore): CategoryScore | undefined {
	let weakest: CategoryScore | undefined;
	for (const category of skill.categories) {
		if (category.score < 100 && (!weakest || category.score < weakest.score)) {
			weakest = category;
		}
	}
	return weakest;
}

/** Diminishing returns: the first fixes in a category count most, and FIXES_TO_FILL of them fill it. */
function fixShare(fixes: number): number {
	return Math.min(1, Math.log(1 + fixes) / Math.log(1 + FIXES_TO_FILL));
}

/**
 * The Security Skill Score, built from data already stored: fixes (the XP-earning, capped count, which is harder to
 * farm than the report count) and completed missions, each mapped to its OWASP category.
 *
 * Only categories this build can score are included: one with no rule and no mission could never fill. A category
 * with no missions in this build is scored on fixes alone, out of 100.
 */
export function computeSkillScore(
	state: SkillScoreInput,
	rules: readonly Rule[] = allRules,
	challenges: readonly Challenge[] = challengeDefinitions
): SkillScore {
	const completed = new Set(state.completedChallengeIds ?? []);
	const categories: CategoryScore[] = [];
	let total = 0;
	for (const category of Object.values(OWASP)) {
		const categoryRules = rules.filter((rule) => rule.owaspCategory === category);
		const missions = challenges.filter((challenge) => challenge.category === category);
		if (categoryRules.length === 0 && missions.length === 0) {
			continue;
		}
		const fixes = categoryRules.reduce((sum, rule) => sum + (state.fixedByRule[rule.id] ?? 0), 0);
		const missionsCompleted = missions.filter((mission) => completed.has(mission.id)).length;
		const score = missions.length === 0
			? 100 * fixShare(fixes)
			: MISSION_POINTS * (missionsCompleted / missions.length) + FIX_POINTS * fixShare(fixes);
		total += score;
		const code = category.slice(0, 3);
		categories.push({
			category,
			code,
			shortName: SHORT_NAMES[code] ?? category,
			score: Math.round(score),
			missionsCompleted,
			missionsTotal: missions.length,
			fixes,
		});
	}
	const overall = categories.length === 0
		? 0
		: Math.round(total / categories.length);
	return { overall, categories };
}
