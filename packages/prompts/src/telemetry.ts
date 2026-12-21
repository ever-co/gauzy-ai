import type { ResolvedPrompt } from './prompt.service';

/** A registry lookup does not authorize exporting employee inputs, model replies or prompt snapshots. */
export const promptTelemetry: (
	functionId: string,
	prompt: ResolvedPrompt,
) => { isEnabled: false } = () => ({ isEnabled: false });
