export interface TrackedFinding {
	ruleId: string;
	xp: number;
	fingerprint: string;
	evidence?: string;
}

export interface CurrentFinding {
	ruleId: string;
	fingerprint: string;
}

export interface ResolutionResult {
	resolved: TrackedFinding[];
	/** Findings that vanished from the scan while the problem stayed, so they earn nothing. */
	denied: { reason: 'value-still-present' | 'file-emptied'; count: number }[];
}

function literalIsPresent(value: string, source: string): boolean {
	return ['"', "'", '`'].some((quote) => source.includes(`${quote}${value}${quote}`));
}

/**
 * Decides which findings from the last save were really fixed. Findings are counted per rule rather than
 * matched by occurrence key: keys renumber when an earlier finding goes away, so deleting an ignored
 * finding could otherwise pay out for a different one that's still in the file.
 *
 * `current` has to include ignored findings. Suppressing a finding must not look like fixing it.
 * `previouslyIgnored` lists the fingerprints that were already ignored at the last save: those were never
 * tracked, so they can't stand in for a tracked finding, and a real fix beside one still pays.
 */
export function resolveFindings(
	previous: TrackedFinding[],
	current: CurrentFinding[],
	source: { text: string; canonicalText: string },
	previouslyIgnored: string[] = []
): ResolutionResult {
	const alreadyIgnored = new Map<string, number>();
	for (const fingerprint of previouslyIgnored) {
		alreadyIgnored.set(fingerprint, (alreadyIgnored.get(fingerprint) ?? 0) + 1);
	}
	const stillFlagged = new Map<string, number>();
	const unmatchedFingerprints = new Map<string, number>();
	for (const finding of current) {
		const ignoredMatches = alreadyIgnored.get(finding.fingerprint) ?? 0;
		if (ignoredMatches > 0) {
			alreadyIgnored.set(finding.fingerprint, ignoredMatches - 1);
			continue;
		}
		stillFlagged.set(finding.ruleId, (stillFlagged.get(finding.ruleId) ?? 0) + 1);
		unmatchedFingerprints.set(finding.fingerprint, (unmatchedFingerprints.get(finding.fingerprint) ?? 0) + 1);
	}

	const gone: TrackedFinding[] = [];
	const previousCounts = new Map<string, number>();
	const absent: TrackedFinding[] = [];
	for (const finding of previous) {
		previousCounts.set(finding.ruleId, (previousCounts.get(finding.ruleId) ?? 0) + 1);
		const matches = unmatchedFingerprints.get(finding.fingerprint) ?? 0;
		if (matches > 0) {
			unmatchedFingerprints.set(finding.fingerprint, matches - 1);
		} else {
			absent.push(finding);
		}
	}
	for (const [ruleId, count] of previousCounts) {
		const fixedCount = Math.max(0, count - (stillFlagged.get(ruleId) ?? 0));
		gone.push(...absent.filter((finding) => finding.ruleId === ruleId).slice(0, fixedCount));
	}

	if (gone.length > 0 && source.canonicalText.trim() === '') {
		return { resolved: [], denied: [{ reason: 'file-emptied', count: gone.length }] };
	}

	const resolved = gone.filter((finding) => !finding.evidence
		|| !(literalIsPresent(finding.evidence, source.text) || literalIsPresent(finding.evidence, source.canonicalText)));
	const stillPresent = gone.length - resolved.length;
	return { resolved, denied: stillPresent > 0 ? [{ reason: 'value-still-present', count: stillPresent }] : [] };
}
