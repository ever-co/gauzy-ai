import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { verifyAnalysisGrant } from '@packages/auth/analysis-grant';
import {
	checked,
	type Grant,
	sha,
	signed,
	timestamp,
} from '@packages/auth/analysis-wire';
import { ProtectedAnalysisJob } from '@packages/entities/protectedAnalysisJob.entity';
import { ReviewModel } from '@packages/ai/review-model';
import { PluginRegistry } from '@packages/plugin/plugin-registry.service';
import { AnalysisController } from './analysis.controller';
import { AnalysisJobs } from './analysis-jobs.service';
import type { TriggerService } from './trigger.service';

jest.mock('./trigger.service', () => ({ TriggerService: jest.fn() }));

describe('protected analysis', () => {
	const env = process.env;
	const original = global.fetch;
	const scope = {
		tenant: 'a',
		org: 'org',
		actor: 'alice',
		employee: 'staff',
	};
	const fields = { brief: 'Test brief', profile: 'Test skills' };
	const worker = 'worker-test-key'.repeat(3);
	const headers = {
		'x-scheduler': 'trigger-dev',
		'x-analysis-worker': worker,
	};
	let data: DataSource;
	let api: AnalysisController;
	let grant: Grant;
	let trigger: jest.Mock;
	let token: string;
	let model: ReviewModel;
	let calls: string[];

	beforeAll(async () => {
		data = await new DataSource({
			type: 'sqljs',
			entities: [ProtectedAnalysisJob],
			synchronize: true,
		}).initialize();
	});
	afterAll(async () => {
		await data.destroy();
	});
	beforeEach(() => {
		const pair = generateKeyPairSync('ed25519');
		process.env = {
			...env,
			GAUZY_ANALYSIS_ENABLED: 'true',
			GAUZY_ANALYSIS_PEER_ORIGIN: 'https://app.example',
			GAUZY_ANALYSIS_RULES: JSON.stringify([
				{
					...scope,
					revision: 4,
					expires: timestamp() + 500,
					purposes: ['proposal', 'screening', 'score', 'image'],
				},
			]),
			GAUZY_ANALYSIS_SIGNING_KEY: pair.privateKey
				.export({ format: 'der', type: 'pkcs8' })
				.toString('base64url'),
			GAUZY_ANALYSIS_PEER_KEY: pair.publicKey
				.export({ format: 'der', type: 'spki' })
				.toString('base64url'),
			GAUZY_ANALYSIS_TARGETS: JSON.stringify([
				{
					tenant: 'a',
					org: 'org',
					origin: 'https://model.example',
					deployment: 'test',
					tokenEnv: 'GAUZY_ANALYSIS_MODEL_TEST',
				},
			]),
			GAUZY_ANALYSIS_MODEL_TEST: 'model-test-key'.repeat(3),
			GAUZY_ANALYSIS_DISPATCH: 'trigger',
			TRIGGER_DEV_ENABLED: 'true',
			GAUZY_ANALYSIS_WORKER_KEY: worker,
		};
		model = new ReviewModel({
			isEnabled: () => true,
		} as unknown as PluginRegistry);
		trigger = jest.fn().mockResolvedValue('handle');
		api = new AnalysisController(
			new AnalysisJobs(data.getRepository(ProtectedAnalysisJob), model, {
				trigger,
				isEnabled: () => true,
			} as unknown as TriggerService),
		);
		grant = {
			iss: 'gauzy',
			aud: 'gauzy-ai',
			...scope,
			job: randomUUID(),
			resource: randomUUID(),
			purpose: 'proposal',
			fields: ['brief', 'profile'],
			revision: 4,
			digest: sha(fields),
			prompt: 'review-proposal-1',
			schema: 1,
			iat: timestamp(),
			exp: timestamp() + 90,
		};
		token = signed(grant, 'gauzy-analysis-grant');
		calls = [];
		global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			const headers = init?.headers as Record<string, string>;
			expect(init?.redirect).toBe('error');
			if (url === 'https://model.example/v1/chat/completions') {
				calls.push('model');
				expect(body.model).toBe('Qwen/Qwen4-35B-A3B');
				expect(body.messages[1].content).toBe(JSON.stringify(fields));
				expect(headers['Idempotency-Key']).toBe(grant.job);
				expect(headers['X-Analysis-Proof']).toBeUndefined();
				return Promise.resolve(
					Response.json({
						model: body.model,
						choices: [
							{
								message: {
									role: 'assistant',
									content: '{"draft":"For review"}',
								},
							},
						],
					}),
				);
			}
			const action = String(url).split('/').pop();
			if (action !== 'read' && action !== 'return')
				throw new Error('Unexpected analysis callback');
			calls.push(action);
			expect(headers.Authorization).toBeUndefined();
			expect(
				checked(headers['X-Analysis-Proof'], 'gauzy-analysis-proof'),
			).toMatchObject({
				action,
				job: grant.job,
				grant: sha(token),
				digest: sha(body),
				aud: 'gauzy',
				iss: 'gauzy-ai',
			});
			if (action === 'read')
				return Promise.resolve(Response.json({ fields }));
			expect(body).toEqual({
				job: grant.job,
				result: { draft: 'For review' },
			});
			return Promise.resolve(
				Response.json({ job: grant.job, state: 'returned' }),
			);
		});
	});
	afterEach(() => {
		process.env = env;
		global.fetch = original;
	});

	it('loads without a plugin registry for schema generation and denies analysis', async () => {
		const moduleRef = await Test.createTestingModule({
			providers: [ReviewModel],
		}).compile();
		try {
			expect(() => moduleRef.get(ReviewModel).authorize(grant)).toThrow(
				'Analysis unavailable',
			);
			expect(global.fetch).not.toHaveBeenCalled();
		} finally {
			await moduleRef.close();
		}
	});

	it('uses the injected registry when the application enables the capability', async () => {
		const isEnabled = jest.fn().mockReturnValue(true);
		const moduleRef = await Test.createTestingModule({
			providers: [
				ReviewModel,
				{ provide: PluginRegistry, useValue: { isEnabled } },
			],
		}).compile();
		try {
			const review = moduleRef.get(ReviewModel);
			expect(review.authorize(grant).deployment).toBe('test');
			isEnabled.mockReturnValue(false);
			expect(() => review.authorize(grant)).toThrow(
				'Analysis unavailable',
			);
			expect(global.fetch).not.toHaveBeenCalled();
		} finally {
			await moduleRef.close();
		}
	});

	it('rejects tenant-only callers and malformed or mis-scoped grants before dispatch', async () => {
		await expect(
			api.enqueue({ 'x-app-id': 'tenant' }, { grant: token }),
		).rejects.toThrow();
		for (const change of [
			{ actor: 'other' },
			{ employee: 'other' },
			{ org: 'other' },
			{ tenant: 'other' },
			{ aud: 'other' },
			{ revision: 2 },
			{ iat: timestamp() + 5 },
			{ exp: timestamp() },
			{ exp: timestamp() + 125 },
			{ fields: ['brief', 'extra'] },
			{ purpose: 'image', prompt: 'review-image-1', fields: ['image'] },
			{ schema: 2 },
			{ prompt: 'unapproved' },
			{ other: true },
		]) {
			const bad = signed({ ...grant, ...change }, 'gauzy-analysis-grant');
			await expect(api.enqueue({}, { grant: bad })).rejects.toThrow();
		}
		expect(() => verifyAnalysisGrant(token + 'bad')).toThrow();
		expect(trigger).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});
	it.each(['disabled', 'worker', 'policy', 'peer', 'scheduler'])(
		'does not dispatch after revocation during admission (%s)',
		async (change) => {
			const repo = data.getRepository(ProtectedAnalysisJob);
			const insert = repo.insert.bind(repo);
			const spy = jest
				.spyOn(repo, 'insert')
				.mockImplementationOnce(async (row) => {
					const result = await insert(row);
					if (change === 'disabled')
						process.env.GAUZY_ANALYSIS_ENABLED = 'false';
					if (change === 'worker')
						delete process.env.GAUZY_ANALYSIS_WORKER_KEY;
					if (change === 'policy')
						process.env.GAUZY_ANALYSIS_RULES = '[]';
					if (change === 'peer')
						process.env.GAUZY_ANALYSIS_PEER_ORIGIN =
							'https://other.example';
					if (change === 'scheduler')
						process.env.TRIGGER_DEV_ENABLED = 'false';
					return result;
				});
			try {
				await expect(
					api.enqueue({}, { grant: token }),
				).resolves.toEqual({
					job: grant.job,
					state: 'denied',
				});
				expect(trigger).not.toHaveBeenCalled();
				expect(calls).toEqual([]);
				expect(
					await repo.findOneByOrFail({ job: grant.job }),
				).toMatchObject({
					state: 'denied',
					sealed: null,
				});
			} finally {
				spy.mockRestore();
			}
		},
	);

	it('queues no delegation or content and atomically claims each job once, even across conflicting submissions', async () => {
		const { job } = grant;
		await api.enqueue({}, { grant: token });
		await api.enqueue({}, { grant: token });
		expect(trigger).toHaveBeenCalledTimes(1);
		expect(trigger).toHaveBeenCalledWith('protected-analysis', { job });
		const row = await data
			.getRepository(ProtectedAnalysisJob)
			.findOneByOrFail({ job });
		expect(row.sealed).toBeTruthy();
		expect(JSON.stringify(row)).not.toMatch(
			/skills|employee|alice|eyJhbGc/,
		);
		await expect(
			api.enqueue(
				{},
				{
					grant: signed(
						{ ...grant, resource: randomUUID() },
						'gauzy-analysis-grant',
					),
				},
			),
		).rejects.toThrow();
		await expect(
			api.run({ 'x-scheduler': 'trigger-dev' }, { job }),
		).rejects.toThrow();
		await expect(api.run(headers, { job, fields })).rejects.toThrow();
		await Promise.all([
			api.run(headers, { job }),
			api.run(headers, { job }),
		]);
		await expect(api.run(headers, { job })).resolves.toEqual({
			job,
			state: 'returned',
		});
		expect(calls).toEqual(['read', 'model', 'return']);
		expect(
			(
				await data
					.getRepository(ProtectedAnalysisJob)
					.findOneByOrFail({ job })
			).sealed,
		).toBeNull();
	});
	it.each(['truncated', 'changed'])(
		'rejects a %s stored receipt before reading any input',
		async (damage) => {
			const { job } = grant;
			await api.enqueue({}, { grant: token });
			const jobs = data.getRepository(ProtectedAnalysisJob);
			const row = await jobs.findOneByOrFail({ job });
			if (!row.sealed) throw new Error('Missing test receipt');
			const bytes = Buffer.from(row.sealed, 'base64url');
			bytes[12] ^= 1;
			const sealed =
				damage === 'truncated' ? bytes.subarray(0, 27) : bytes;
			await jobs.update(
				{ job },
				{ sealed: sealed.toString('base64url') },
			);
			await expect(api.run(headers, { job })).resolves.toEqual({
				job,
				state: 'denied',
			});
			expect((await jobs.findOneByOrFail({ job })).sealed).toBeNull();
			expect(global.fetch).not.toHaveBeenCalled();
		},
	);

	it('rejects malformed or partial model responses without a fallback', async () => {
		const message = {
			role: 'assistant',
			content: '{"draft":"For review"}',
		};
		for (const choices of [
			null,
			[],
			[null],
			[{ message: null }],
			[{ message, finish_reason: 'length' }],
			[{ message, finish_reason: false }],
		]) {
			global.fetch = jest
				.fn()
				.mockResolvedValue(
					Response.json({ model: 'Qwen/Qwen4-35B-A3B', choices }),
				);
			await expect(model.evaluate(grant, fields)).rejects.toThrow(
				'Analysis unavailable',
			);
			expect(global.fetch).toHaveBeenCalledTimes(1);
		}
	});

	it.each(['scheduler', 'worker'])(
		'stops after the read when the %s is disabled',
		async (change) => {
			const { job } = grant;
			await api.enqueue({}, { grant: token });
			const request = global.fetch;
			global.fetch = async (input, init) => {
				const response = await request(input, init);
				if (change === 'scheduler')
					process.env.TRIGGER_DEV_ENABLED = 'false';
				else delete process.env.GAUZY_ANALYSIS_WORKER_KEY;
				return response;
			};
			await expect(api.run(headers, { job })).resolves.toEqual({
				job,
				state: 'denied',
			});
			expect(calls).toEqual(['read']);
		},
	);

	it('denies a queued job if the scoped grant is withdrawn', async () => {
		await api.enqueue({}, { grant: token });
		process.env.GAUZY_ANALYSIS_RULES = '[]';
		await expect(
			api.run(headers, { job: grant.job }),
		).resolves.toMatchObject({ state: 'denied' });
		expect(calls).toEqual([]);
	});
	it('requires the approved plugin, dedicated vision configuration, exact source digest and strict result shape', async () => {
		expect(() => model.authorize({ ...grant, purpose: 'image' })).toThrow();
		expect(() =>
			new ReviewModel({
				isEnabled: () => false,
			} as unknown as PluginRegistry).authorize(grant),
		).toThrow();
		await expect(
			model.evaluate(grant, { ...fields, brief: 'Other' }),
		).rejects.toThrow();
		await expect(
			model.evaluate(grant, { ...fields, raw: 'extra' }),
		).rejects.toThrow();
		expect(calls).toEqual([]);
		for (const extra of [
			{ content: '{"draft":"x","send":true}' },
			{ content: '{"draft":"x"}', tool_calls: [] },
		]) {
			global.fetch = jest.fn().mockResolvedValue(
				Response.json({
					model: 'Qwen/Qwen4-35B-A3B',
					choices: [{ message: { role: 'assistant', ...extra } }],
				}),
			);
			await expect(model.evaluate(grant, fields)).rejects.toThrow();
		}
	});
	it('rejects shared deployment or model credentials across organizations', () => {
		const targets = process.env.GAUZY_ANALYSIS_TARGETS;
		if (!targets) throw new Error('Missing test targets');
		const [target] = JSON.parse(targets);
		for (const change of [
			{ deployment: 'other' },
			{ tokenEnv: 'GAUZY_ANALYSIS_MODEL_OTHER' },
		]) {
			process.env.GAUZY_ANALYSIS_TARGETS = JSON.stringify([
				target,
				{ ...target, org: 'other', ...change },
			]);
			expect(() => model.authorize(grant)).toThrow();
		}
	});

	it('terminates on a denied read and never sends an answer or fallback', async () => {
		process.env.GAUZY_ANALYSIS_DISPATCH = 'inline';
		global.fetch = jest
			.fn()
			.mockResolvedValue(
				new Response('private failure', { status: 403 }),
			);
		await expect(api.enqueue({}, { grant: token })).resolves.toEqual({
			job: grant.job,
			state: 'denied',
		});
		await expect(api.enqueue({}, { grant: token })).resolves.toMatchObject({
			state: 'denied',
		});
		expect(global.fetch).toHaveBeenCalledTimes(1);
		expect(trigger).not.toHaveBeenCalled();
	});
});
