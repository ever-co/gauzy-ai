import { DataSource, EntitySchema } from 'typeorm';
import { AuthMethod } from '@packages/core/enums/auth-method.enum';
import type { CustomRequest } from '@packages/core/interfaces/custom-request.interface';
import { Employee, JobSearchCriterion } from '@packages/entities';
import { CriteriaReplacementController } from './criteria-replacement.controller';

jest.mock('@packages/entities', () => ({
	Employee: class Employee {
		id?: string;
	},
	JobSearchCriterion: class JobSearchCriterion {
		id?: string;
	},
}));

const scope = {
	tenantId: 'external-tenant',
	organizationId: 'external-org',
	employeeId: 'external-staff',
};
const grant = { ...scope, appId: 'fixture-client', expires: 4102444800 };
const authorized = {
	authMethod: AuthMethod.ApiKey,
	tenant: {
		id: 'tenant',
		externalTenantId: scope.tenantId,
		isActive: true,
		isArchived: false,
	},
	tenantApiKey: { apiKey: grant.appId },
} as unknown as CustomRequest;
const owner = {
	id: 'staff',
	tenantId: 'tenant',
	orgId: 'org',
	externalTenantId: scope.tenantId,
	externalOrgId: scope.organizationId,
	externalEmployeeId: scope.employeeId,
};
const base = {
	id: { type: 'uuid', primary: true, generated: 'uuid' },
	tenantId: { type: String },
	orgId: { type: String, nullable: true },
	updatedAt: { type: Date, updateDate: true },
	isActive: { type: Boolean, default: true },
	isArchived: { type: Boolean, default: false },
} as const;
const env = process.env;
let db: DataSource;
let controller: CriteriaReplacementController;

beforeEach(async () => {
	process.env = {
		...env,
		IS_DISABLE_AUTH: 'false',
		GAUZY_AI_CRITERIA_SYNC_SCOPES: JSON.stringify([grant]),
	};
	db = await new DataSource({
		type: 'sqljs',
		synchronize: true,
		entities: [
			new EntitySchema({
				name: 'Employee',
				target: Employee,
				columns: {
					...base,
					externalEmployeeId: { type: String },
					externalTenantId: { type: String },
					externalOrgId: { type: String },
				},
			}),
			new EntitySchema({
				name: 'JobSearchCriterion',
				target: JobSearchCriterion,
				tableName: 'criteria',
				columns: {
					...base,
					employeeId: { type: String },
					keyword: { type: String, nullable: true },
					categoryId: { type: String, nullable: true },
					country: { type: String, nullable: true },
				},
			}),
		],
	}).initialize();
	await db.getRepository(Employee).insert(owner);
	await db.getRepository(JobSearchCriterion).insert([
		{
			id: 'one',
			tenantId: 'tenant',
			orgId: 'org',
			employeeId: 'staff',
			keyword: 'previous',
		},
		{
			id: 'two',
			tenantId: 'other',
			employeeId: 'staff',
			keyword: 'other tenant',
		},
		{
			id: 'three',
			tenantId: 'tenant',
			employeeId: 'other',
			keyword: 'other employee',
		},
		{
			id: 'four',
			tenantId: 'tenant',
			employeeId: 'staff',
			keyword: 'archived',
			isArchived: true,
		},
	]);
	controller = new CriteriaReplacementController(db);
});

afterEach(async () => {
	process.env = env;
	if (db?.isInitialized) await db.destroy();
});

const current = async () =>
	(await controller.current(authorized, scope)).revision;
const stored = async () =>
	(await db.getRepository(JobSearchCriterion).find())
		.map((row) => row.keyword)
		.sort();
const unchanged = ['archived', 'other employee', 'other tenant', 'previous'];

it('replaces active criteria atomically, rejects a stale write, and allows explicit clearing', async () => {
	const revision = await current();
	const request = {
		...scope,
		revision,
		criteria: [{ keyword: 'new' }, { keyword: 'second' }],
	};
	await expect(controller.replace(authorized, request)).resolves.toEqual({
		protocol: 'criteria-v1',
		revision,
		appliedCount: 2,
	});
	expect(await stored()).toEqual([
		'archived',
		'new',
		'other employee',
		'other tenant',
		'second',
	]);
	await expect(
		controller.replace(authorized, { ...request, criteria: [] }),
	).rejects.toMatchObject({ status: 409 });
	await controller.replace(authorized, {
		...scope,
		revision: await current(),
		criteria: [],
	});
	expect(await stored()).toEqual([
		'archived',
		'other employee',
		'other tenant',
	]);
	const empty = await current();
	await controller.replace(authorized, {
		...scope,
		revision: empty,
		criteria: [],
	});
	expect(await current()).not.toBe(empty);
});

it('rolls back the deletion and employee timestamp if the database refuses the insert', async () => {
	const revision = await current();
	await db.query(
		"CREATE TRIGGER reject_insert BEFORE INSERT ON criteria BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
	);
	const result = controller.replace(authorized, {
		...scope,
		revision,
		criteria: [{ keyword: 'private-input' }],
	});
	await expect(result).rejects.toMatchObject({
		status: 500,
		message: 'Criteria synchronization was not confirmed.',
	});
	expect(
		JSON.stringify(await result.catch((error: unknown) => error)),
	).not.toMatch(/fixture failure|private-input/);
	expect(await stored()).toEqual(unchanged);
	expect(await current()).toBe(revision);
});

it('does not disclose a revision to a bearer, another app, another tenant, or an expired or ambiguous grant', async () => {
	for (const request of [
		{},
		{ ...authorized, authMethod: AuthMethod.BearerToken },
		{ ...authorized, tenantApiKey: { apiKey: 'other' } },
		{
			...authorized,
			tenant: { ...authorized.tenant, externalTenantId: 'other' },
		},
	]) {
		await expect(
			controller.current(request as CustomRequest, scope),
		).rejects.toMatchObject({ status: 403 });
	}
	for (const policy of [
		'[]',
		'invalid',
		JSON.stringify([grant, grant]),
		JSON.stringify([{ ...grant, expires: 0 }]),
	]) {
		process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = policy;
		await expect(current()).rejects.toMatchObject({ status: 403 });
	}
});

it('authorizes again on write and refuses cross-scope or unrecognized input without changing rows', async () => {
	const revision = await current();
	for (const row of [
		{},
		{ keyword: 'invalid', id: 'two' },
		{ employeeId: 'other' },
		{ keyword: '' },
		{ keyword: 5 },
	]) {
		await expect(
			controller.replace(authorized, {
				...scope,
				revision,
				criteria: [row],
			}),
		).rejects.toMatchObject({ status: 400 });
	}
	for (const mismatch of [
		{ employeeId: 'other' },
		{ organizationId: 'other' },
		{ tenantId: 'other' },
	]) {
		await expect(
			controller.replace(authorized, {
				...scope,
				revision,
				...mismatch,
				criteria: [],
			}),
		).rejects.toMatchObject({ status: 403 });
	}
	process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES = '[]';
	await expect(
		controller.replace(authorized, { ...scope, revision, criteria: [] }),
	).rejects.toMatchObject({ status: 403 });
	expect(await stored()).toEqual(unchanged);
});

it('refuses ambiguous or missing employee mappings and preserves local-only filters', async () => {
	const employees = db.getRepository(Employee);
	await employees.insert({ ...owner, id: 'duplicate' });
	await expect(current()).rejects.toMatchObject({ status: 409 });
	await employees.update(
		{ externalEmployeeId: scope.employeeId },
		{ isActive: false },
	);
	await expect(current()).rejects.toMatchObject({ status: 409 });
	await employees.update({ id: owner.id }, { isActive: true });
	await db
		.getRepository(JobSearchCriterion)
		.update({ id: 'one' }, { country: 'local-only' });
	await expect(current()).rejects.toMatchObject({ status: 409 });
	expect(await stored()).toEqual(unchanged);
});
