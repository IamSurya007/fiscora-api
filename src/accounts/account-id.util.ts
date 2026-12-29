import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { Account } from '../database/entities/account.entity';

/**
 * Account ids are a single global primary key, but clients choose them
 * (mobile uses its local id, every user's default account is "default_bank").
 * TypeORM's save() updates whatever row has that key, so an id already owned by
 * another user would move that user's account to the caller. Keep the requested
 * id only when it is free or already the caller's; otherwise use a fresh UUID
 * (callers keep the client's id in `clientId`, which every lookup also checks).
 * An account the caller removed also keeps its id: saving over it would lose
 * its name, digits and balance, and it could not be restored.
 */
export async function ownAccountId(
  repo: Repository<Account>,
  userId: string,
  requestedId?: string | null,
): Promise<string> {
  if (!requestedId) return randomUUID();
  const holder = await repo.findOne({
    where: { id: requestedId },
    select: { id: true, userId: true, isDeleted: true },
  });
  return !holder || (holder.userId === userId && !holder.isDeleted)
    ? requestedId
    : randomUUID();
}
