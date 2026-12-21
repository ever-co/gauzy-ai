import 'reflect-metadata';
import { AiModule } from './ai.module';
import { AiService } from './ai.service';
import { ImageAnalyzeService } from './image-analyze.service';

// Inspect the Nest registration without loading deployment settings or a model client.
jest.mock('@packages/config', () => ({ ConfigurationService: class {} }));
jest.mock('@packages/config/openai', () => ({}));
jest.mock('@packages/prompts/prompts.module', () => ({
	PromptsModule: class {},
}));
jest.mock('@nestjs/config', () => ({
	ConfigModule: { forRoot: () => class {} },
}));
jest.mock('./ai.service', () => ({ AiService: class {} }));
jest.mock('./ai-scoring.service', () => ({ AiScoringService: class {} }));
jest.mock('./openai/openai.service', () => ({ OpenAIService: class {} }));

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
