/// <reference types="multer" />
import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ConfigurationService } from '@packages/config';
import type { PluginSwitch } from '@packages/plugin/plugin.interface';
import type { OpenAIService } from './openai/openai.service';

function denyImageAnalysis(): Promise<never> {
	return Promise.reject(
		new ForbiddenException('Use an approved image review.'),
	);
}

/**
 * @deprecated Existing imports must fail closed. Neither an upload nor a URL carries the
 * employee's image approval. Use the signed protected-analysis job and its review flow.
 */
@Injectable()
export class ImageAnalyzeService {
	public readonly analyzeImages: (
		files: Express.Multer.File[],
	) => Promise<never>;
	public readonly analyzeImageUrls: (urls: string[]) => Promise<never>;

	// Preserve the constructor signature for direct callers without retaining any credentials.
	constructor(
		configuration: ConfigurationService,
		client: OpenAIService,
		plugins?: PluginSwitch,
	);
	constructor() {
		this.analyzeImages = denyImageAnalysis;
		this.analyzeImageUrls = denyImageAnalysis;
	}
}
