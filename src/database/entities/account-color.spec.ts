import { getMetadataArgsStorage } from 'typeorm';
import { Account } from './account.entity';

it('reads an account colour from Postgres as a number, as phones require', () => {
  const column = getMetadataArgsStorage().columns.find((c) => c.target === Account && c.propertyName === 'colorValue');
  const transformer = column!.options.transformer as { from: (v: unknown) => unknown };
  expect(transformer.from('4280962800')).toBe(4280962800);
});
