import 'reflect-metadata';
import { AiModule } from './ai.module';
import { AiService } from './ai.service';
import { ImageAnalyzeService } from './image-analyze.service';

// Inspect the Nest registration without loading deployment settings or a model client.
jest.mock('@packages/config', () => ({ ConfigurationService: jest.fn() }));
jest.mock('@packages/config/openai', () => ({}));
jest.mock('@packages/prompts/prompts.module', () => ({
	PromptsModule: jest.fn(),
}));
jest.mock('@nestjs/config', () => ({
	ConfigModule: { forRoot: () => jest.fn() },
}));
jest.mock('./ai.service', () => ({ AiService: jest.fn() }));
jest.mock('./ai-scoring.service', () => ({ AiScoringService: jest.fn() }));
jest.mock('./openai/openai.service', () => ({ OpenAIService: jest.fn() }));

it('does not expose a raw screenshot controller or provider in the application', () => {
	const controllers = Reflect.getMetadata('controllers', AiModule) ?? [];
	const providers = Reflect.getMetadata('providers', AiModule);
	expect(providers).toContain(AiService);
	expect(providers).not.toContain(ImageAnalyzeService);
	expect(
		controllers.map((controller: { name: string }) => controller.name),
	).not.toContain('ImageAnalyzeController');
});

it('denies both legacy methods before reading an upload or fetching a URL, even with the plugin enabled', async () => {
	const client = { createChatCompletion: jest.fn() };
	const service = new ImageAnalyzeService({} as never, client as never, {
		isEnabled: () => true,
	});
	const read = jest.fn(() => {
		throw new Error('Legacy path read the input');
	});
	const items = new Proxy([], { get: read });
	await expect(service.analyzeImages(items)).rejects.toMatchObject({
		status: 403,
	});
	await expect(service.analyzeImageUrls(items)).rejects.toMatchObject({
		status: 403,
	});
	expect(read).not.toHaveBeenCalled();
	expect(client.createChatCompletion).not.toHaveBeenCalled();
});
