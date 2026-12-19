import { task } from '@trigger.dev/sdk/v3';
import { TRIGGER_TASKS } from '../../packages/trigger/src/trigger.tasks';

/** Only the random job identifier crosses the scheduler boundary, in either direction. */
export async function runProtectedAnalysis(payload: { job: string }) {
	const key = process.env.GAUZY_ANALYSIS_WORKER_KEY;
	const origin = process.env.GAUZY_AI_API_URL;
	if (
		!key ||
		key.length < 32 ||
		!origin ||
		new URL(origin).origin !== origin ||
		!origin.startsWith('https://') ||
		Object.keys(payload).length !== 1 ||
		typeof payload.job !== 'string' ||
		!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
			payload.job,
		)
	)
		throw new Error('Analysis unavailable');
	const response = await fetch(origin + '/api/protected-analysis/run', {
		method: 'POST',
		redirect: 'error',
		credentials: 'omit',
		headers: {
			'Content-Type': 'application/json',
			'X-Scheduler': 'trigger-dev',
			'X-Analysis-Worker': key,
		},
		body: JSON.stringify({ job: payload.job }),
		signal: AbortSignal.timeout(60000),
	});
	if (!response.ok) throw new Error('Analysis unavailable');
	await response.body?.cancel();
	return { job: payload.job };
}

export const protectedAnalysisTask = task({
	id: TRIGGER_TASKS.protectedAnalysis,
	retry: { maxAttempts: 1 },
	run: runProtectedAnalysis,
});
