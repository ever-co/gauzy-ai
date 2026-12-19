import { randomUUID } from 'node:crypto';
import { runProtectedAnalysis } from '../../../src/trigger/protected-analysis';

jest.mock('@trigger.dev/sdk/v3', () => ({
	task: (settings: unknown) => settings,
}));

describe('protected analysis worker', () => {
	const env = process.env;
	const original = global.fetch;
	const job = randomUUID();
	const key = 'sample-worker-credential'.repeat(2);

	beforeEach(() => {
		process.env = {
			...env,
			GAUZY_AI_API_URL: 'https://ai.example',
			GAUZY_ANALYSIS_WORKER_KEY: key,
		};
		global.fetch = jest
			.fn()
			.mockResolvedValue(Response.json({ job, state: 'returned' }));
	});
	afterEach(() => {
		process.env = env;
		global.fetch = original;
	});

	it('forwards only a job ID with the dedicated worker credential', async () => {
		await expect(runProtectedAnalysis({ job })).resolves.toEqual({ job });
		expect(global.fetch).toHaveBeenCalledWith(
			'https://ai.example/api/protected-analysis/run',
			expect.objectContaining({
				method: 'POST',
				redirect: 'error',
				credentials: 'omit',
				body: JSON.stringify({ job }),
				headers: {
					'Content-Type': 'application/json',
					'X-Scheduler': 'trigger-dev',
					'X-Analysis-Worker': key,
				},
			}),
		);
	});

	it('refuses extra data, insecure destinations and missing worker keys', async () => {
		const extra = { job, text: 'sample' };
		await expect(runProtectedAnalysis(extra)).rejects.toThrow();
		await expect(runProtectedAnalysis({ job: 'wrong' })).rejects.toThrow();
		process.env.GAUZY_AI_API_URL = 'http://ai.example';
		await expect(runProtectedAnalysis({ job })).rejects.toThrow();
		process.env.GAUZY_AI_API_URL = 'https://ai.example';
		delete process.env.GAUZY_ANALYSIS_WORKER_KEY;
		await expect(runProtectedAnalysis({ job })).rejects.toThrow();
		expect(global.fetch).not.toHaveBeenCalled();
	});
});
