import { PlayerState } from '../state/store';
import { OWASP } from '../rules/owasp';
import { challengeDefinitions } from './challenges';
import { FLAME_ICON } from './streak';

const STREAK_BADGES = [7, 30] as const;

export interface BadgeDefinition {
  id: string;
  name: string;
  description: string;
  icon: string[];
  color: string;
  proOnly?: boolean;
  isUnlocked(state: PlayerState): boolean;
}

const DROPLET_ICON = [
  '00011000',
  '00011000',
  '00111100',
  '01111110',
  '11111111',
  '11111111',
  '01111110',
  '00111100',
];

const CHECKBOX_ICON = [
  '11111110',
  '10000010',
  '10000010',
  '10001010',
  '10010010',
  '10100010',
  '10000010',
  '11111110',
];

const LIGHTNING_ICON = [
  '00011000',
  '00110000',
  '01100000',
  '11111100',
  '00011000',
  '00110000',
  '01100000',
  '11000000',
];

const BROOM_ICON = [
  '00000110',
  '00001100',
  '00011000',
  '00110000',
  '01100000',
  '11111110',
  '11111110',
  '01010100',
];

const SHIELD_ICON = [
  '01111110',
  '11111111',
  '11111111',
  '11011011',
  '11111111',
  '01111110',
  '00111100',
  '00011000',
];

const MAGNIFIER_ICON = [
  '00111000',
  '01000100',
  '10000010',
  '10000010',
  '01000100',
  '00111000',
  '00000110',
  '00000011',
];

const STAR_ICON = [
  '00011000',
  '00111100',
  '01111110',
  '11111111',
  '01111110',
  '00111100',
  '01100110',
  '11000011',
];

const INJECTION_ICON = [
  '00011000',
  '00011000',
  '11111111',
  '00111100',
  '00111100',
  '00111100',
  '00011000',
  '00011000',
];

/** Two flames: the 30-day streak. */
const TWIN_FLAME_ICON = [
  '01000010',
  '01100110',
  '11100111',
  '11110111',
  '11111111',
  '11011011',
  '11011011',
  '01111110',
];

const KEY_ICON = [
  '00111000',
  '00101000',
  '00111000',
  '00001000',
  '00001000',
  '00001000',
  '00011000',
  '00011000',
];
export const badgeDefinitions: BadgeDefinition[] = [
  {
    id: 'first-fix',
    name: 'First Blood',
    description: 'Fixed your first vulnerability.',
    icon: DROPLET_ICON,
    color: '#DC143C',
    isUnlocked: (state) => state.vulnerabilitiesFixed >= 1,
  },
  {
    id: 'issue-5',
    name: 'Issue Tracker',
    description: 'Fixed 5 vulnerabilities.',
    icon: CHECKBOX_ICON,
    color: '#CD7F32',
    isUnlocked: (state) => state.vulnerabilitiesFixed >= 5,
  },
  {
    id: 'issue-10',
    name: 'Momentum',
    description: 'Fixed 10 vulnerabilities.',
    icon: LIGHTNING_ICON,
    color: '#8FAADC',
    isUnlocked: (state) => state.vulnerabilitiesFixed >= 10,
  },
  {
    id: 'issue-50',
    name: 'Cleanup Crew',
    description: 'Fixed 50 vulnerabilities.',
    icon: BROOM_ICON,
    color: '#FFD700',
    isUnlocked: (state) => state.vulnerabilitiesFixed >= 50,
  },
  {
    id: 'issue-100',
    name: 'Elite Defender',
    description: 'Fixed 100 vulnerabilities.',
    icon: SHIELD_ICON,
    color: '#B9F2FF',
    isUnlocked: (state) => state.vulnerabilitiesFixed >= 100,
  },
  {
    id: 'secret-hunter',
    name: 'Secret Hunter',
    description: 'Fixed 5 hardcoded secrets.',
    icon: MAGNIFIER_ICON,
    color: '#9B59B6',
    isUnlocked: (state) => (state.fixedByRule['hardcoded-secret'] ?? 0) >= 5,
  },
  {
    id: 'level-5',
    name: 'Rising Star',
    description: 'Reached Level 5.',
    icon: STAR_ICON,
    color: '#FFD700',
    isUnlocked: (state) => state.level >= 5,
  },
  {
    id: 'streak-7',
    name: 'On Fire',
    description: `Kept a ${STREAK_BADGES[0]}-day streak.`,
    icon: FLAME_ICON,
    color: '#FF8C1A',
    isUnlocked: (state) => (state.bestStreak ?? 0) >= STREAK_BADGES[0],
  },
  {
    id: 'streak-30',
    name: 'Eternal Flame',
    description: `Kept a ${STREAK_BADGES[1]}-day streak.`,
    icon: TWIN_FLAME_ICON,
    color: '#4FC3F7',
    isUnlocked: (state) => (state.bestStreak ?? 0) >= STREAK_BADGES[1],
  },
  {
    id: 'injection-slayer',
    name: 'Injection Slayer',
    description: 'Complete every injection mission.',
    icon: INJECTION_ICON,
    color: '#FF5EA8',
    proOnly: true,
    isUnlocked: (state) => {
      const injectionChallenges = challengeDefinitions.filter((challenge) => challenge.category === OWASP.injection);
      const completed = new Set(state.completedChallengeIds ?? []);
      // A build without missions (the open-source build) has none to complete, so the badge stays locked.
      return injectionChallenges.length > 0 && injectionChallenges.every((challenge) => completed.has(challenge.id));
    },
  },
  {
    id: 'crypto-guardian',
    name: 'Crypto Guardian',
    description: 'Complete every cryptographic failures mission.',
    icon: KEY_ICON,
    color: '#75E6DA',
    proOnly: true,
    isUnlocked: (state) => {
      const categoryChallenges = challengeDefinitions.filter((challenge) => challenge.category === OWASP.cryptographicFailures);
      const completed = new Set(state.completedChallengeIds ?? []);
      // A build without missions (the open-source build) has none to complete, so the badge stays locked.
      return categoryChallenges.length > 0 && categoryChallenges.every((challenge) => completed.has(challenge.id));
    },
  },
];

export function getNewlyUnlockedBadges(state: PlayerState): BadgeDefinition[] {
  return badgeDefinitions.filter(
    (badge) => !state.badges.includes(badge.id) && badge.isUnlocked(state)
  );
}
