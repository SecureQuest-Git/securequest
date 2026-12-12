import * as assert from 'assert';
import { extendStreak, localDateString, previousDay, streakView } from '../gamification/streak';

suite('streak', () => {
	test('previousDay crosses month, year and leap-day boundaries', () => {
		assert.strictEqual(previousDay('2026-03-01'), '2026-02-28');
		assert.strictEqual(previousDay('2028-03-01'), '2028-02-29');
		assert.strictEqual(previousDay('2027-01-01'), '2026-12-31');
	});

	test('localDateString uses the local calendar day', () => {
		assert.strictEqual(localDateString(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
	});

	test('the first active day starts a streak of one', () => {
		assert.deepStrictEqual(extendStreak({}, '2026-12-10'), { streakDays: 1, streakLastDate: '2026-12-10', bestStreak: 1 });
	});

	test('a second action on the same day changes nothing', () => {
		const once = extendStreak({}, '2026-12-10');
		assert.deepStrictEqual(extendStreak(once, '2026-12-10'), once);
	});

	test('consecutive days grow the streak, and a missed day restarts it but keeps the best', () => {
		let state = extendStreak({}, '2026-12-08');
		state = extendStreak(state, '2026-12-09');
		state = extendStreak(state, '2026-12-10');
		assert.strictEqual(state.streakDays, 3);
		state = extendStreak(state, '2026-12-12');
		assert.deepStrictEqual(state, { streakDays: 1, streakLastDate: '2026-12-12', bestStreak: 3 });
	});

	test('the view is active today, at risk the day after, and gone after a missed day', () => {
		const state = { streakDays: 4, streakLastDate: '2026-12-10', bestStreak: 6 };
		assert.deepStrictEqual(streakView(state, '2026-12-10'), { days: 4, best: 6, status: 'active' });
		assert.deepStrictEqual(streakView(state, '2026-12-11'), { days: 4, best: 6, status: 'at-risk' });
		assert.deepStrictEqual(streakView(state, '2026-12-12'), { days: 0, best: 6, status: 'none' });
		assert.deepStrictEqual(streakView({}, '2026-12-12'), { days: 0, best: 0, status: 'none' });
	});
});
