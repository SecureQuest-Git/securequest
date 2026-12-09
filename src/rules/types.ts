import * as vscode from 'vscode';
import { FileKind } from '../engine/fileKinds';

export interface RuleFinding {
	key?: string;
	index?: number;
	length?: number;
	message: string;
	xp?: number;
	range?: vscode.Range;
	evidence?: string;
}

export interface Rule {
	id: string;
	xpReward: number;
	tier: 'free' | 'paid';
	owaspCategory?: string;
	/** The file kinds this rule runs on. Rules without it are JavaScript rules and run on source code only. */
	fileKinds?: readonly FileKind[];
	explanation?: string;
	/**
	 * The rule looks for request input (req.query, req.params, req.body) at a sink. It also scans the taint
	 * view of the file, where variables holding request input read as the input itself.
	 */
	tracksRequestInput?: boolean;
	scan(text: string): RuleFinding[];
	detect?(document: vscode.TextDocument): RuleFinding[];
}