import { OpenAIService } from './openai.service';

jest.mock('@packages/config/config', () => ({
	ConfigurationService: jest.fn(),
}));
jest.mock('openai', () => ({
	__esModule: true,
	default: class {
		chat = {
			completions: {
				create: jest
					.fn()
					.mockResolvedValueOnce({
						choices: [{ message: { content: 'private-response' } }],
					})
					.mockRejectedValueOnce(new Error('private-error')),
			},
		};
	},
}));

afterEach(() => {
	jest.restoreAllMocks();
});

it('keeps tenant details, prompts, completions and provider errors out of console output', async () => {
	const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
	const warn = jest
		.spyOn(console, 'warn')
		.mockImplementation(() => undefined);
	const service = new OpenAIService({
		openAIModel: () => 'Qwen/Qwen4-35B-A3B',
		openAIApiKey: () => 'private-token',
		openAIOrganizationId: () => 'private-organization',
	} as never);
	await expect(service.createChatCompletion('private-prompt')).resolves.toBe(
		'private-response',
	);
	await expect(
		service.createChatCompletion('private-prompt'),
	).resolves.toBeUndefined();
	expect(log).not.toHaveBeenCalled();
	expect(warn.mock.calls).toEqual([['Chat completion failed.']]);
});
