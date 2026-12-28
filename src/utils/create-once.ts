import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Matches, ValidateIf } from 'class-validator';
import { EntityManager, FindOptionsWhere, Repository } from 'typeorm';

/**
 * Optional id chosen by the client for a new record. Sending the same create
 * again with the same id (a lost reply, a double tap) returns the first record
 * instead of making a second one. Older apps don't send it and work as before.
 */
export function IsClientId() {
  return applyDecorators(
    ApiPropertyOptional({
      description:
        'Client-chosen id (a UUID). Repeating a create with the same id returns the first record.',
    }),
    ValidateIf((_o, value) => value !== undefined),
    Matches(/^[A-Za-z0-9_-]{8,64}$/, {
      message: 'clientId must be 8-64 letters, digits, "-" or "_"',
    }),
  );
}

/**
 * One writer at a time per user and record type, until the transaction ends.
 * The same key as SyncService, so a web request and a phone's sync batch for
 * the same record also wait for each other.
 */
export async function lockUserRecords(
  m: EntityManager,
  userId: string,
  kind: string,
): Promise<void> {
  await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `sync:${userId}:${kind}`,
  ]);
}

/**
 * Saves a new record, or returns the one this user already saved under
 * [clientId]. The client's id is never used as the primary key: ids are global
 * and saving over one could take another user's record.
 */
export async function createOnce<
  T extends { userId: string; clientId: string | null },
>(
  repo: Repository<T>,
  kind: string,
  userId: string,
  clientId: string | undefined,
  save: (m: EntityManager) => Promise<T>,
): Promise<{ record: T; repeated: boolean }> {
  if (!clientId) return { record: await save(repo.manager), repeated: false };
  return repo.manager.transaction(async (m) => {
    await lockUserRecords(m, userId, kind);
    const record = await m.findOne(repo.target, {
      where: { userId, clientId } as FindOptionsWhere<T>,
    });
    if (record) return { record, repeated: true };
    return { record: await save(m), repeated: false };
  });
}
