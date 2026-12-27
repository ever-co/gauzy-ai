import { AiService } from './ai.service';
import { AiScoringService } from './ai-scoring.service';
import { requireStandaloneAnalysis } from './legacy-analysis';
import { generateObject, generateText } from 'ai';

jest.mock('@packages/config', () => ({ ConfigurationService: jest.fn() }));
jest.mock('@packages/prompts', () => ({
	...jest.requireActual('@packages/prompts/catalog'),
	...jest.requireActual('@packages/prompts/telemetry'),
	PromptService: jest.fn(),
}));
jest.mock('ai', () => ({ generateObject: jest.fn(), generateText: jest.fn() }));
jest.mock('@openrouter/ai-sdk-provider', () => ({
	createOpenRouter: () => (model: string) => model,
}));
jest.mock('html-to-text', () => ({ htmlToText: (value: string) => value }));

const original = process.env;
const model = 'Qwen/Qwen4-35B-A3B';
const config = {
	openRouterApiKey: jest.fn(() => 'synthetic-only'),
	aiScoringModel: () => model,
	openAIModel: () => model,
};
const input = {
	title: 'fixture',
	employeeTemplate: 'fixture',
	qa: 'question',
} as never;
const plugins = { isEnabled: () => true };
const prompts = { get: jest.fn(() => Promise.resolve({ text: 'fixture' })) };
const proposals = new AiService(config as never, prompts as never, plugins);
const scores = new AiScoringService(config as never, prompts as never, plugins);

beforeEach(() => {
	process.env = { ...original, GAUZY_ANALYSIS_ENABLED: 'false' };
	jest.clearAllMocks();
});

afterEach(() => {
	process.env = original;
});

it.each(['true', 'invalid'])(
	'rejects legacy proposals and scoring before configuration lookup in mode %s',
	async (mode) => {
		process.env.GAUZY_ANALYSIS_ENABLED = mode;
		await expect(proposals.generateProposal(input)).rejects.toMatchObject({
			status: 403,
		});
		await expect(
			scores.scoreMatch({} as never, {} as never),
		).rejects.toMatchObject({ status: 403 });
		expect(config.openRouterApiKey).not.toHaveBeenCalled();
		expect(prompts.get).not.toHaveBeenCalled();
		expect(generateText).not.toHaveBeenCalled();
		expect(generateObject).not.toHaveBeenCalled();
	},
);

it('does not send screening questions or release a draft when protected review starts mid-request', async () => {
	(generateText as unknown as jest.Mock).mockImplementationOnce(() => {
		process.env.GAUZY_ANALYSIS_ENABLED = 'true';
		return Promise.resolve({ text: 'draft' });
	});
	await expect(proposals.generateProposal(input)).rejects.toMatchObject({
		status: 403,
	});
	expect(generateText).toHaveBeenCalledTimes(1);
	expect(prompts.get).toHaveBeenCalledTimes(1);
	expect(generateObject).not.toHaveBeenCalled();
});

it.each([undefined, '', ' ', 'false'])(
	'keeps the standalone path open when the mode is %p',
	(mode) => {
		if (mode === undefined) delete process.env.GAUZY_ANALYSIS_ENABLED;
		else process.env.GAUZY_ANALYSIS_ENABLED = mode;
		expect(requireStandaloneAnalysis).not.toThrow();
	},
);

it.each(['true', 'TRUE', '1', 'false ', 'invalid'])(
	'refuses the standalone path when the mode is %p',
	(mode) => {
		process.env.GAUZY_ANALYSIS_ENABLED = mode;
		expect(requireStandaloneAnalysis).toThrow('Use an approved employee review.');
	},
);

it('keeps the existing standalone proposal path without SDK content tracing', async () => {
	(generateText as unknown as jest.Mock).mockResolvedValueOnce({
		text: 'draft',
	});
	(generateObject as unknown as jest.Mock).mockResolvedValueOnce({
		object: { answers: ['answer'] },
	});
	await expect(proposals.generateProposal(input)).resolves.toMatchObject({
		proposal: 'draft',
	});
	for (const send of [generateText, generateObject]) {
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				model,
				experimental_telemetry: { isEnabled: false },
			}),
		);
	}
});

it('blocks scoring before sending anything if the mode changes during prompt resolution', async () => {
	prompts.get.mockImplementationOnce(() => {
		process.env.GAUZY_ANALYSIS_ENABLED = 'true';
		return Promise.resolve({ text: 'fixture' });
	});
	await expect(
		scores.scoreMatch({} as never, {} as never),
	).rejects.toMatchObject({ status: 403 });
	expect(generateObject).not.toHaveBeenCalled();
});

it('withholds the score when protected review starts after dispatch', async () => {
	(generateObject as unknown as jest.Mock).mockImplementationOnce(() => {
		process.env.GAUZY_ANALYSIS_ENABLED = 'true';
		return Promise.resolve({ object: { matchScore: 60 } });
	});
	await expect(
		scores.scoreMatch({} as never, {} as never),
	).rejects.toMatchObject({ status: 403 });
	expect(generateObject).toHaveBeenCalledWith(
		expect.objectContaining({
			model,
			experimental_telemetry: { isEnabled: false },
		}),
	);
});
