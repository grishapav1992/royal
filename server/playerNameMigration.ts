import { playerNameV1 as rules, reservedNamePatternV2 } from '../src/shared/playerName';
import type { SchemaMigration } from './database-migrations';

const valid = `length(name) BETWEEN ${rules.min} AND ${rules.max}
  AND name COLLATE "C" ~ '${rules.pattern}'
  AND lower(translate(name COLLATE "C", '_-', '')) NOT IN ('${rules.reserved.join("','")}')`;

/** The ALTER locks out writers until backfill, validation and uniqueness commit together. */
export const playerNameMigration: SchemaMigration = {
  id: 'game-account-names-v1',
  statements: [
    'ALTER TABLE accounts ADD COLUMN name_review BOOLEAN NOT NULL DEFAULT false',
    `DO $migration$
    DECLARE
      item record;
      candidate text;
      attempt integer;
      suffix text;
    BEGIN
      FOR item IN
        SELECT * FROM (
          SELECT id, name, created_at, (${valid}) AS valid,
            name = 'Игрок ' || upper(left(id, 6)) AS automatic,
            row_number() OVER (PARTITION BY lower(name COLLATE "C") ORDER BY created_at, id) AS position
          FROM accounts
        ) ranked WHERE NOT valid OR position > 1
        ORDER BY automatic DESC, created_at, id
      LOOP
        attempt := 0;
        LOOP
          IF item.valid THEN
            suffix := '_' || (attempt + 2)::text;
            candidate := rtrim(left(item.name, ${rules.max} - length(suffix)), '_-') || suffix;
          ELSIF attempt = 0 AND item.id COLLATE "C" ~ '^[0-9A-Fa-f]{6}' THEN
            candidate := 'Player_' || upper(left(item.id, 6));
          ELSE
            candidate := 'Player_' || upper(left(md5(item.id || ':' || attempt), 9));
          END IF;
          EXIT WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE lower(name COLLATE "C") = lower(candidate COLLATE "C"));
          attempt := attempt + 1;
        END LOOP;
        UPDATE accounts SET name = candidate, name_review = NOT item.automatic WHERE id = item.id;
      END LOOP;
    END $migration$`,
    `ALTER TABLE accounts ADD CONSTRAINT accounts_name_format_v1 CHECK (${valid})`,
    'CREATE UNIQUE INDEX accounts_name_unique_v1 ON accounts (lower(name COLLATE "C"))',
    // A previous backend may still register accounts during a rollback.
    `CREATE FUNCTION account_legacy_default_v1() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        NEW.name := 'Player_' || upper(left(md5(NEW.id), 9));
        RETURN NEW;
      END $fn$`,
    `CREATE TRIGGER account_legacy_default_v1 BEFORE INSERT ON accounts
      FOR EACH ROW WHEN (NEW.name = 'Игрок ' || upper(left(NEW.id, 6))) EXECUTE FUNCTION account_legacy_default_v1()`,
  ],
};

const reservedV2 = `lower(name COLLATE "C") ~ '${reservedNamePatternV2}'`;

/** Leave v1 checksums and uniqueness intact. Block new aliases before fixing existing ones. */
export const reservedNameMigration: SchemaMigration = {
  id: 'game-account-names-v2',
  statements: [
    `ALTER TABLE accounts ADD CONSTRAINT accounts_name_reserved_v2 CHECK (NOT (${reservedV2})) NOT VALID`,
    `DO $migration$
    DECLARE
      item record;
      candidate text;
      attempt integer;
    BEGIN
      FOR item IN SELECT id FROM accounts WHERE ${reservedV2} ORDER BY id
      LOOP
        attempt := 0;
        LOOP
          candidate := 'Player_' || upper(left(md5(item.id || ':' || attempt), 9));
          EXIT WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE lower(name COLLATE "C") = lower(candidate COLLATE "C"));
          attempt := attempt + 1;
        END LOOP;
        UPDATE accounts SET name = candidate, name_review = true WHERE id = item.id;
      END LOOP;
    END $migration$`,
    'ALTER TABLE accounts VALIDATE CONSTRAINT accounts_name_reserved_v2',
  ],
};
