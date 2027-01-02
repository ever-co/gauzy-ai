import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { EmployeeJobPostController } from '@packages/employeeJobPost/employeeJobPost.controller';
import { EmployeeJobPostService } from '@packages/employeeJobPost/employeeJobPost.service';
import { CriteriaReplacementController } from './criteria-replacement.controller';

jest.mock('@packages/entities', () => ({
	Employee: class Employee {},
	EmployeeJobPost: class EmployeeJobPost {},
	JobSearchCriterion: class JobSearchCriterion {},
}));
jest.mock('@packages/dto/employeeJobPost.dto', () => ({
	EmployeeJobPostDTO: class EmployeeJobPostDTO {},
}));
jest.mock('@packages/employeeJobPost/employeeJobPost.service', () => ({
	EmployeeJobPostService: class EmployeeJobPostService {},
}));

const jobPosts = { replaceOne: jest.fn(), createOne: jest.fn() };

@Module({
	controllers: [EmployeeJobPostController],
	providers: [{ provide: EmployeeJobPostService, useValue: jobPosts }],
})
class JobPosts {}

@Module({
	controllers: [CriteriaReplacementController],
	providers: [{ provide: DataSource, useValue: {} }],
})
class Criteria {}

const stands: Record<string, typeof JobPosts | typeof Criteria> = {
	EmployeeJobPostModule: JobPosts,
	JobSearchCriteriaModule: Criteria,
};

/** The two modules in the order AppModule imports them: Nest registers routes in that order. */
const wired = () => {
	const source = readFileSync(join(__dirname, '../../../src/app.module.ts'), 'utf8');
	return [...source.matchAll(/^\t\t(EmployeeJobPostModule|JobSearchCriteriaModule),\r?$/gm)].map(([, name]) => name);
};

describe('criteria replacement routes', () => {
	const env = process.env;
	let app: INestApplication;

	beforeAll(async () => {
		process.env = { ...env, GAUZY_AI_CRITERIA_SYNC_SCOPES: '[]' };
		const fixture = await Test.createTestingModule({ imports: wired().map((name) => stands[name]) }).compile();
		app = fixture.createNestApplication();
		await app.init();
	});

	afterAll(async () => {
		process.env = env;
		await app?.close();
	});

	const scope = { tenantId: 'tenant', organizationId: 'org', employeeId: 'staff' };

	it('finds both modules in AppModule', () => {
		expect(wired().sort()).toEqual(['EmployeeJobPostModule', 'JobSearchCriteriaModule']);
	});

	// Without a grant this controller answers 403. `PUT api/employee/job/:id` would answer 400: not a UUID.
	it('PUT api/employee/job/search-criteria reaches this controller, not PUT api/employee/job/:id', async () => {
		await request(app.getHttpServer())
			.put('/api/employee/job/search-criteria')
			.send({ ...scope, revision: 'a'.repeat(64), criteria: [] })
			.expect(403);
		expect(jobPosts.replaceOne).not.toHaveBeenCalled();
	});

	it('POST api/employee/job/search-criteria/revision reaches this controller', async () => {
		await request(app.getHttpServer()).post('/api/employee/job/search-criteria/revision').send(scope).expect(403);
		expect(jobPosts.createOne).not.toHaveBeenCalled();
	});
});
