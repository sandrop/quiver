import type { EngineInterface } from "claude-code";

export type Insertion =
	| { via: "prompt" }
	| { via: "clipboard"; reason: string }
	| { via: "none"; reason: string };

// Only unquoted `$(date)` and `$(date +FORMAT)` expand. FORMAT reaches `date`
// as one argv element starting with `+`, never through a shell; anything that
// looks like shell syntax stays as typed.
const DATE = /\$\(date(?: \+([^()$`;|&'"]*))?\)/g;

// True when `index` sits inside another `$(...)`, closed or not: that whole
// substitution stays as typed, date included. Inside a substitution, quoted or
// backslash-escaped parentheses are text, so they never open or close one;
// outside one, a quote is prose (an apostrophe) and starts nothing.
function insideSubstitution(command: string, index: number): boolean {
	const opens: boolean[] = [];
	let quote = "";
	for (let i = 0; i < index; i++) {
		const c = command.charAt(i);
		if (quote) {
			if (c === quote) quote = "";
			else if (c === "\\" && quote === '"') i++;
		} else if (c === "\\") i++;
		else if (opens.includes(true) && (c === "'" || c === '"')) quote = c;
		else if (c === "(") opens.push(command[i - 1] === "$");
		else if (c === ")") opens.pop();
	}
	return opens.includes(true);
}

export async function expandDates(
	$: EngineInterface,
	command: string,
): Promise<string> {
	let out = "";
	let last = 0;
	for (const m of command.matchAll(DATE)) {
		if (insideSubstitution(command, m.index)) continue;
		const argv = m[1] === undefined ? ["date"] : ["date", `+${m[1]}`];
		// A run that fails, cannot start or is denied leaves the text as typed.
		let value = m[0];
		let why = "";
		try {
			const run = await $.process.run(argv);
			if (run.exitCode === 0) value = run.stdout.replace(/\n$/, "");
			else {
				const first = run.stderr.split("\n").find((line) => line.trim());
				why = `exit ${run.exitCode}${first ? `: ${first}` : ""}`;
			}
		} catch (err) {
			why = err instanceof Error ? err.message : String(err);
		}
		if (why) $.ui.toast(`quiver: date failed (${why}); inserted as typed`);
		out += command.slice(last, m.index) + value;
		last = m.index + m[0].length;
	}
	return out + command.slice(last);
}

// The one insertion path list mode and pane mode both call. It writes the
// draft at the cursor and never submits, runs or calls a tool. A filled `!`
// never enters bash mode, only a typed one does, so a shell entry also tells
// the person to retype it.
export async function insertCommand(
	$: EngineInterface,
	command: string,
): Promise<Insertion> {
	const text = command.startsWith("! ")
		? command
		: await expandDates($, command);
	const filled = await $.prompt.fill({ text, mode: "insert" });
	if (filled.isFilled) {
		if (command.startsWith("! ")) {
			$.ui.toast(
				"quiver: shell entry inserted; delete the ! and type it again to run it in the shell",
			);
		}
		return { via: "prompt" };
	}

	// A hook's refusal carries no cause: an absent one reads as plain refused.
	const reason = filled.refusal ?? "refused";
	const copied = await $.ui.copy({ text });
	if (copied.isCopied) {
		$.ui.toast(`quiver: prompt unavailable (${reason}); copied to clipboard`);
		return { via: "clipboard", reason };
	}

	const both = `${reason}, ${copied.reason}`;
	$.ui.toast(`quiver: could not insert or copy (${both})`);
	return { via: "none", reason: both };
}
