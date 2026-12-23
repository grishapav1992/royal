"""Runs the parts of the production backup tool that decide what is copied, on the database of backup.test.ts. Prints one JSON line."""
import importlib.util
import json
from pathlib import Path
import sys
sys.dont_write_bytecode = True

finance = Path(__file__).resolve().parents[2] / 'deployment/finance'
spec = importlib.util.spec_from_file_location('ops', finance / 'operations.py')
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)
node, config, database, schema = sys.argv[1:]
# On the server these requests go to psql inside the database container.
ops.psql_args = lambda _container: [node, str(finance / 'test-postgres-fingerprint.mjs'), '--copy-client', config, database]

tables = ops.fingerprint_inventory(database)
part = [table for table in tables if table['table'].startswith(schema + '.')]
print(json.dumps({
    'schemas': list(ops.ROYAL_SCHEMAS), 'owners': ops.ROYAL_OWNERS, 'logins': list(ops.ROYAL_LOGINS),
    'copied': ops.unified_inventory(database, 'BEGIN READ ONLY; '),
    'checked': [table['table'] for table in tables],
    'unsafe_roles': ops.audit_royal_roles(database, ['royal_game_app', 'royal_payments_app']),
    'digest': ops.fingerprint_v2(database, part)[0] if part else None,
}))
