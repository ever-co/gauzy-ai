/// <reference types="multer" />
import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ConfigurationService } from '@packages/config';
import type { PluginSwitch } from '@packages/plugin/plugin.interface';
import type { OpenAIService } from './openai/openai.service';

/**
 * @deprecated Existing imports must fail closed. Neither an upload nor a URL carries the
 * employee's image approval. Use the signed protected-analysis job and its review flow.
 */
@Injectable()
export class ImageAnalyzeService {
	// Preserve the constructor signature for direct callers without retaining any credentials.
	constructor(
		_configuration: ConfigurationService,
		_client: OpenAIService,
		_plugins?: PluginSwitch,
	) {}

	public async analyzeImages(_files: Express.Multer.File[]): Promise<never> {
		throw new ForbiddenException('Use an approved image review.');
	}

	public async analyzeImageUrls(_urls: string[]): Promise<never> {
		throw new ForbiddenException('Use an approved image review.');
	}
}
