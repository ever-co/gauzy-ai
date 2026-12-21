import { randomUUID } from 'node:crypto';
import {
	PERMITTED,
	type Grant,
	sha,
	timestamp,
} from '@packages/auth/analysis-wire';
import { PluginRegistry } from '@packages/plugin/plugin-registry.service';
import { REVIEW_INSTRUCTION, REVIEW_PROMPTS } from '@packages/prompts/catalog';
import { promptTelemetry } from '@packages/prompts/telemetry';
import { ReviewModel } from './review-model';

const original = process.env;
const target = {
	tenant: 'tenant',
	org: 'org',
	origin: 'https://model.example',
	deployment: 'fixture',
	tokenEnv: 'GAUZY_ANALYSIS_MODEL_TEST',
	vision: true,
};
const text = { brief: 'Synthetic job', profile: 'Fixture skills' };
const image =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';
const cases = [
	{
		purpose: 'proposal',
		plugin: 'proposal-generation',
		fields: text,
		result: { draft: 'Draft.' },
	},
	{
		purpose: 'screening',
		plugin: 'proposal-generation',
		fields: { ...text, question: 'Which skill?' },
		result: { answer: 'Skill.' },
	},
	{
		purpose: 'score',
		plugin: 'match-scoring',
		fields: text,
		result: { score: 60, reason: 'Skill overlap.' },
	},
	{
		purpose: 'image',
		plugin: 'screenshot-analysis',
		fields: { image },
		result: { description: 'One pixel.' },
	},
] as const;

beforeEach(() => {
	process.env = {
		...original,
		GAUZY_ANALYSIS_TARGETS: JSON.stringify([target]),
		GAUZY_ANALYSIS_MODEL_TEST: 'synthetic-only'.repeat(3),
	};
});

afterEach(() => {
	process.env = original;
	jest.restoreAllMocks();
});

it.each(cases)(
	'pins the $purpose review to its own prompt, capability and response schema',
	async ({ purpose, plugin, fields, result }) => {
		const model = new ReviewModel(
			new PluginRegistry([
				{
					plugin: {
						name: plugin,
						kind: 'ai',
						description: 'Synthetic',
					},
					enabled: true,
				},
			]),
		);
		const revision = `review-${purpose}-1` as const;
		const grant: Grant = {
			iss: 'gauzy',
			aud: 'gauzy-ai',
			tenant: target.tenant,
			org: target.org,
			employee: 'staff',
			actor: 'actor',
			job: randomUUID(),
			resource: randomUUID(),
			purpose,
			fields: PERMITTED[purpose],
			revision: 1,
			digest: sha(fields),
			prompt: revision,
			schema: 1,
			iat: timestamp(),
			exp: timestamp() + 90,
		};
		const reply = (value: object) =>
			Response.json({
				model: 'Qwen/Qwen4-35B-A3B',
				choices: [
					{
						message: {
							role: 'assistant',
							content: JSON.stringify(value),
						},
					},
				],
			});
		const send = jest
			.spyOn(globalThis, 'fetch')
			.mockRejectedValue(new Error('Unexpected request'));
		await expect(
			model.evaluate({ ...grant, prompt: `review-${purpose}-2` }, fields),
		).rejects.toThrow();
		await expect(
			new ReviewModel(new PluginRegistry([])).evaluate(grant, fields),
		).rejects.toThrow();
		if (purpose === 'image') {
			process.env.GAUZY_ANALYSIS_TARGETS = JSON.stringify([
				{ ...target, vision: false },
			]);
			await expect(model.evaluate(grant, fields)).rejects.toThrow();
			process.env.GAUZY_ANALYSIS_TARGETS = JSON.stringify([target]);
		}
		expect(send).not.toHaveBeenCalled();
		send.mockResolvedValueOnce(reply(result)).mockResolvedValueOnce(
			reply({ ...result, action: 'apply' }),
		);
		await expect(model.evaluate(grant, fields)).resolves.toEqual(result);
		const body = JSON.parse(String(send.mock.calls[0][1]?.body));
		expect(body.model).toBe('Qwen/Qwen4-35B-A3B');
		expect(body.messages[0]).toEqual({
			role: 'system',
			content: REVIEW_INSTRUCTION + REVIEW_PROMPTS[revision],
		});
		await expect(model.evaluate(grant, fields)).rejects.toThrow();
		expect(send).toHaveBeenCalledTimes(2);
	},
);

it('keeps employee content and serialized prompt references out of AI SDK traces', () => {
	for (const operation of [
		'proposal-generation',
		'qa-answer-generation',
		'job-match-scoring',
	]) {
		const settings = promptTelemetry(operation, {
			name: 'job',
			source: 'langfuse',
			version: 3,
			text: 'private-input',
			langfusePrompt: 'private-prompt',
		});
		expect(settings.isEnabled).toBe(false);
		expect(JSON.stringify(settings)).not.toContain('private-');
	}
});
