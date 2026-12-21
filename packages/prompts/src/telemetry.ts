import type { ResolvedPrompt } from './prompt.service';

/** A registry lookup does not authorize exporting employee inputs, model replies or prompt snapshots. */
export function promptTelemetry(_functionId: string, _prompt: ResolvedPrompt) {
	return { isEnabled: false };
}
