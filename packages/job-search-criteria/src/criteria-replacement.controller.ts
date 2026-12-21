import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	ForbiddenException,
	Header,
	HttpCode,
	HttpStatus,
	InternalServerErrorException,
	Post,
	Put,
	Req,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { AuthMethod } from '@packages/core/enums/auth-method.enum';
import type { CustomRequest } from '@packages/core/interfaces/custom-request.interface';
import { rowLockOption } from '@packages/core/persistence/row-lock';
import { Employee, JobSearchCriterion } from '@packages/entities';

const PROTOCOL = 'criteria-v1';
const fields = [
	'keyword',
	'jobType',
	'category',
	'categoryId',
	'occupation',
	'occupationId',
] as const;
type Criterion = Partial<Record<(typeof fields)[number], string>>;
interface Scope {
	tenantId: string;
	organizationId: string;
	employeeId: string;
}

function identifier(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
}

function record(
	value: unknown,
	keys: readonly string[],
): asserts value is Record<string, unknown> {
	if (
		!value ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		Object.keys(value).some((key) => !keys.includes(key))
	) {
		throw new BadRequestException('Invalid criteria request.');
	}
}

function criterion(value: unknown): Criterion {
	record(value, fields);
	const row: Criterion = {};
	for (const key of fields) {
		const text = value[key];
		if (text === undefined) continue;
		if (typeof text !== 'string' || !text.trim() || text.length > 255) {
			throw new BadRequestException('Invalid criterion.');
		}
		row[key] = text;
	}
	if (!Object.keys(row).length)
		throw new BadRequestException('Empty criterion.');
	return row;
}

// AuthMiddleware verifies the app's active key and tenant. An opt-in grant pins appId and
// the external tenantId, organizationId and employeeId, with expires in Unix seconds.
function deny(): ForbiddenException {
	return new ForbiddenException('Criteria synchronization not authorized.');
}

function verifyGrant(scope: Scope, appId: string): void {
	let policies: unknown;
	try {
		policies = JSON.parse(
			process.env.GAUZY_AI_CRITERIA_SYNC_SCOPES ?? '[]',
		);
	} catch {
		throw deny();
	}
	if (!Array.isArray(policies)) throw deny();
	const matches = policies.filter(
		(p) =>
			p?.tenantId === scope.tenantId &&
			p.organizationId === scope.organizationId &&
			p.employeeId === scope.employeeId,
	);
	if (
		matches.length !== 1 ||
		matches[0].appId !== appId ||
		!Number.isSafeInteger(matches[0].expires) ||
		matches[0].expires <= Date.now() / 1000
	) {
		throw deny();
	}
}

function requireTenant(request: CustomRequest, scope: Scope): string {
	const { tenant } = request;
	if (
		!identifier(tenant?.id) ||
		tenant.externalTenantId !== scope.tenantId ||
		tenant.isActive !== true ||
		tenant.isArchived !== false
	) {
		throw deny();
	}
	return tenant.id;
}

function authorize(request: CustomRequest, scope: Scope): string {
	if (
		process.env.IS_DISABLE_AUTH === 'true' ||
		request.authMethod !== AuthMethod.ApiKey ||
		!request.tenantApiKey?.apiKey ||
		!Object.values(scope).every(identifier)
	) {
		throw deny();
	}
	const owner = requireTenant(request, scope);
	verifyGrant(scope, request.tenantApiKey.apiKey);
	return owner;
}

async function lockedSnapshot(
	manager: EntityManager,
	owner: string,
	scope: Scope,
) {
	const { tenantId, organizationId, employeeId } = scope;
	const employees = manager.getRepository(Employee);
	const criteria = manager.getRepository(JobSearchCriterion);
	const match = {
		tenantId: owner,
		externalTenantId: tenantId,
		externalOrgId: organizationId,
		externalEmployeeId: employeeId,
		isActive: true,
		isArchived: false,
	};
	const employee = await employees.findOne({
		where: match,
		...rowLockOption(manager),
	});
	if (
		!employee?.id ||
		!employee.updatedAt ||
		(await employees.countBy(match)) !== 1
	) {
		throw new ConflictException('A unique employee mapping is required.');
	}
	const active = {
		tenantId: owner,
		employeeId: employee.id,
		isActive: true,
		isArchived: false,
	};
	const rows = await criteria.find({
		where: active,
		order: { id: 'ASC' },
		...rowLockOption(manager),
	});
	// A legacy row can have no orgId. Never overwrite another organization or local-only filters.
	if (
		rows.some(
			(row) =>
				(row.orgId != null && row.orgId !== employee.orgId) ||
				row.location != null ||
				row.country != null ||
				row.isRemote != null ||
				row.hoursOld != null,
		)
	) {
		throw new ConflictException('Incompatible search criteria.');
	}
	return { employees, criteria, match, employee, active, rows };
}

// Include both the server timestamp and all active row identities. A subsequent replacement or
// a legacy edit changes the revision, including when a replacement clears the last criterion.
function revision(employee: Employee, rows: JobSearchCriterion[]): string {
	return createHash('sha256')
		.update(
			JSON.stringify([
				employee.id,
				employee.updatedAt,
				employee.orgId,
				rows.map((row) => [
					row.id,
					row.updatedAt,
					...fields.map((key) => row[key]),
				]),
			]),
		)
		.digest('hex');
}

function replacementRows(input: Record<string, unknown>): Criterion[] {
	if (
		typeof input.revision !== 'string' ||
		!/^[0-9a-f]{64}$/.test(input.revision) ||
		!Array.isArray(input.criteria) ||
		input.criteria.length > 200
	) {
		throw new BadRequestException('Invalid replacement.');
	}
	return input.criteria.map(criterion);
}

@Controller('api/employee/job/search-criteria')
export class CriteriaReplacementController {
	private readonly db: DataSource;

	constructor(db: DataSource) {
		this.db = db;
	}

	@Post('revision')
	@HttpCode(HttpStatus.OK)
	@Header('Cache-Control', 'no-store')
	current(@Req() request: CustomRequest, @Body() input: unknown) {
		return this.transfer(request, input, false);
	}

	@Put()
	@Header('Cache-Control', 'no-store')
	replace(@Req() request: CustomRequest, @Body() input: unknown) {
		return this.transfer(request, input, true);
	}

	private async transfer(
		request: CustomRequest,
		input: unknown,
		replace: boolean,
	) {
		record(input, [
			'tenantId',
			'organizationId',
			'employeeId',
			...(replace ? ['revision', 'criteria'] : []),
		]);
		const { tenantId, organizationId, employeeId } = input;
		if (
			!identifier(tenantId) ||
			!identifier(organizationId) ||
			!identifier(employeeId)
		) {
			throw new BadRequestException('Missing source scope.');
		}
		const scope = { tenantId, organizationId, employeeId };
		const owner = authorize(request, scope);
		const incoming = replace ? replacementRows(input) : [];

		try {
			return await this.db.transaction(async (manager) => {
				const { employees, criteria, match, employee, active, rows } =
					await lockedSnapshot(manager, owner, scope);
				const current = revision(employee, rows);
				if (authorize(request, scope) !== owner)
					throw new ForbiddenException();
				if (!replace) return { protocol: PROTOCOL, revision: current };
				if (current !== input.revision)
					throw new ConflictException('Search criteria changed.');

				// Keep the employee's matching timestamp monotonic, even across consecutive empty sets.
				const touched = await employees.update(
					{ ...match, id: employee.id },
					{
						updatedAt: new Date(
							Math.max(
								Date.now(),
								employee.updatedAt.getTime() + 1,
							),
						),
					},
				);
				if (touched.affected !== 1)
					throw new ConflictException('Employee mapping changed.');
				const removed = await criteria.delete(active);
				if (removed.affected !== rows.length)
					throw new ConflictException('Search criteria changed.');
				if (incoming.length) {
					const added = await criteria.insert(
						incoming.map((values) => ({
							...active,
							orgId: employee.orgId,
							...values,
						})),
					);
					if (added.identifiers.length !== incoming.length)
						throw new ConflictException('Replacement incomplete.');
				}
				if ((await criteria.countBy(active)) !== incoming.length)
					throw new ConflictException('Replacement incomplete.');
				if (authorize(request, scope) !== owner)
					throw new ForbiddenException();
				return {
					protocol: PROTOCOL,
					revision: current,
					appliedCount: incoming.length,
				};
			});
		} catch (error) {
			// A database exception can contain SQL parameters. Do not send it to the request logger.
			if (
				error instanceof ConflictException ||
				error instanceof ForbiddenException
			)
				throw error;
			throw new InternalServerErrorException(
				'Criteria synchronization was not confirmed.',
			);
		}
	}
}
