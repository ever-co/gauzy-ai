import { ConfigModule } from '@nestjs/config';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import config, { ConfigurationService } from '@packages/config';
import openai from '@packages/config/openai';
import { AiService } from './ai.service';
import { AiScoringService } from './ai-scoring.service';
import { OpenAIService } from './openai/openai.service';
import { PromptsModule } from '@packages/prompts/prompts.module';

@Module({
	imports: [
		ConfigModule.forRoot({
			load: [config, openai],
		}),
		TypeOrmModule.forFeature([]),
		PromptsModule,
	],
	// Raw upload and URL routes carry no employee grant. Image reviews use protected-analysis.
	providers: [
		ConfigurationService,
		AiService,
		AiScoringService,
		OpenAIService
	],
	exports: [
		AiService,
		AiScoringService,
		OpenAIService
	],
})
export class AiModule { }
