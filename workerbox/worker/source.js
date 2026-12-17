// V8's Function constructor inserts two lines; bundleModule adds one header.
const wrapperLines = 3;
const moduleFrame = /(workerbox:\/\/\/[^\s()]+):(\d+):(\d+)(?=\)?$)/;

export function moduleURL(name) {
	// Keep directories visible but never interpolate raw names into a line comment.
	return 'workerbox:///' + (name || 'REPL').split('/').map(part =>
		encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29')
	).join('/');
}

// Normalize only V8 stacks containing module frames. Preserve worker-only errors.
export function normalizeModuleError(error, workerURL) {
	try {
		if (!(error instanceof Error) || typeof error.stack !== 'string') return error;
		const lines = error.stack.split('\n');
		let found = false;
		const stack = [];
		for (const line of lines) {
			if (!/^\s*at /.test(line)) {
				stack.push(line);
				continue;
			}
			if (workerURL && line.replace(/:\d+:\d+\)?$/, '').endsWith(workerURL)) continue;
			stack.push(line.replace(moduleFrame, (location, url, row, column) => {
				found = true;
				return row > wrapperLines ? `${url}:${row - wrapperLines}:${column}` : location;
			}));
		}
		if (found) {
			// A cached module may throw the same Error again. Keep its original stack.
			const copy = structuredClone(error);
			copy.stack = stack.join('\n');
			return copy;
		}
	} catch {
		// Custom stack accessors must not mask the original failure.
	}
	return error;
}
