import * as assert from 'assert';
import { isInJsxChildren } from '../engine/jsxContext';

/** `@` marks the position to check. */
const cases: Array<[string, boolean]> = [
	['const a = <div>\n@<p /></div>;', true],
	['const a = <>\n@<p /></>;', true],
	['const a = <div>\n@{value}</div>;', true],
	["const a = <div>Don't stop\n@<p /></div>;", true],
	['const a = <div><br />\n@<p /></div>;', true],
	['const a = <div>{list.map((x) => <b>{x}</b>)}\n@<p /></div>;', true],
	['const a = <div title="a > b" onClick={() => a > b}>\n@<p /></div>;', true],
	['const f = <T,>(x: T) => <div>\n@{x}</div>;', true],
	['const f = <T extends object>(x: T) => <div>\n@</div>;', true],
	['type F = <T>(x: T) => void;\nconst a = <div>\n@</div>;', true],
	['const r = /[<>]"/;\nconst a = <div>\n@</div>;', true],
	['const s = `<div>${<b>x</b>}`;\nconst a = <div>\n@</div>;', true],
	['const a = (\n@<p />);', false],
	['const a = <div>{\n@value}</div>;', false],
	['const a = <div>{ok && (\n@<p />)}</div>;', false],
	['const a = <p\n@id="a" />;', false],
	['const a = <div></div>;\n@eval(x);', false],
	['const a = "<div>";\n@eval(x);', false],
	['const a = `<div>\n@</div>`;', false],
	['// <div>\n@eval(x);', false],
	['if (a < b) {\n@eval(x);\n}', false],
	['const m = new Map<string, number>();\n@eval(x);', false],
];

suite('isInJsxChildren', () => {
	for (const [source, expected] of cases) {
		test(`${expected ? 'children' : 'code'}: ${source.replace(/\n/g, ' \\n ')}`, () => {
			const offset = source.indexOf('@');
			assert.strictEqual(isInJsxChildren(source.replace('@', ''), offset), expected);
		});
	}
});
