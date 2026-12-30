import * as assert from 'assert';
import { Challenge } from '../gamification/challenges';
import { computeSkillScore, FIX_POINTS, MISSION_POINTS, weakestCategory } from '../gamification/skillScore';
import { OWASP } from '../rules/owasp';
import { Rule } from '../rules/types';

function rule(id: string, owaspCategory?: string): Rule {
	return { id, xpReward: 10, tier: 'free', owaspCategory, scan: () => [] };
}

function mission(id: string, category: string): Challenge {
	return { id, title: id, category, vulnerableSnippet: '', ruleId: 'r', hint: '', xpReward: 50, requiredCode: /x/, whyRisky: '', whyFixWorks: '', exampleFix: '' };
}

const rules = [rule('sqli', OWASP.injection), rule('weak-hash', OWASP.cryptographicFailures), rule('unsafe-regex')];
const missions = [
	mission('i1', OWASP.injection),
	mission('i2', OWASP.injection),
	mission('c1', OWASP.cryptographicFailures),
	mission('a1', OWASP.brokenAccessControl),
];

function score(fixedByRule: Record<string, number>, completedChallengeIds: string[] = []) {
	return computeSkillScore({ fixedByRule, completedChallengeIds }, rules, missions);
}

function category(result: ReturnType<typeof score>, name: string) {
	return result.categories.find((entry) => entry.category === name)!;
}

suite('Security Skill Score', () => {
	test('starts at zero and lists only the categories this build can score', () => {
		const result = score({});
		assert.strictEqual(result.overall, 0);
		assert.deepStrictEqual(result.categories.map((entry) => entry.code), ['A01', 'A04', 'A05']);
		assert.ok(result.categories.every((entry) => entry.score === 0));
	});

	test('a category is full with every mission done and enough fixes', () => {
		const injection = category(score({ sqli: 10 }, ['i1', 'i2']), OWASP.injection);
		assert.strictEqual(injection.score, MISSION_POINTS + FIX_POINTS);
		assert.deepStrictEqual([injection.missionsCompleted, injection.missionsTotal, injection.fixes], [2, 2, 10]);
	});

	test('breadth beats volume: one full category is only its share of the overall score', () => {
		const deep = score({ sqli: 500 }, ['i1', 'i2']);
		assert.strictEqual(category(deep, OWASP.injection).score, 100);
		assert.strictEqual(deep.overall, Math.round(100 / 3));
		const broad = score({ sqli: 3, 'weak-hash': 3 }, ['i1', 'c1', 'a1']);
		assert.ok(broad.overall > deep.overall, `${broad.overall} should beat ${deep.overall}`);
	});

	test('fixes have diminishing returns and stop at their share', () => {
		const points = [1, 3, 10, 200].map((fixes) => category(score({ sqli: fixes }), OWASP.injection).score);
		assert.ok(points[0] > 0 && points[0] < points[1] && points[1] < points[2], points.join(','));
		assert.ok(points[1] - points[0] > (points[2] - points[1]) / 7, 'the first fixes count most');
		assert.strictEqual(points[2], FIX_POINTS);
		assert.strictEqual(points[3], FIX_POINTS);
	});

	test('a category with no missions in this build is scored on fixes alone, out of 100', () => {
		const result = computeSkillScore({ fixedByRule: { sqli: 10 } }, rules, []);
		assert.strictEqual(category(result, OWASP.injection).score, 100);
		assert.deepStrictEqual(result.categories.map((entry) => entry.code), ['A04', 'A05']);
	});

	test('ignores rules with no OWASP category, team rules and unknown missions', () => {
		const result = score({ 'unsafe-regex': 50, 'team-no-console': 50 }, ['gone']);
		assert.strictEqual(result.overall, 0);
	});

	test('the weakest category is the lowest score, ties going to the first in OWASP order', () => {
		assert.strictEqual(weakestCategory(score({}))?.code, 'A01');
		assert.strictEqual(weakestCategory(score({ sqli: 3 }, ['a1']))?.code, 'A04');
		const full = computeSkillScore({ fixedByRule: { sqli: 10, 'weak-hash': 10 } }, rules, []);
		assert.strictEqual(weakestCategory(full), undefined);
		assert.strictEqual(weakestCategory({ overall: 0, categories: [] }), undefined);
	});
});
